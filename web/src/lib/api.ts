import {
  QueryCache,
  QueryClient,
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseQueryResult,
} from '@tanstack/react-query'
import type { Text } from '@shared/speech.ts'
import type { Page } from '@shared/types.ts'
import { say, t } from './i18n.ts'

export type QueryParams = Record<string, string | number | boolean | null | undefined>

export class ApiError extends Error {
  readonly status: number
  readonly body: unknown

  constructor(status: number, message: string, body: unknown = null) {
    super(message)
    this.status = status
    this.body = body
  }
}

export type Transport = (path: string, init?: RequestInit) => Promise<Response>

let transport: Transport = (path, init) => fetch(path, init)

export function useTransport(next: Transport) {
  transport = next
}

export function address(path: string, params: QueryParams = {}): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null && value !== '' && value !== false) query.set(key, value === true ? '1' : String(value))
  }
  const text = query.toString()
  return `/api/${path}${text ? `?${text}` : ''}`
}

const reach: Transport = (path, init) =>
  transport(path, init).catch((error: unknown) => {
    throw init?.signal?.aborted ? error : new Error(t`Relais ist gerade nicht erreichbar`, { cause: error })
  })

async function read<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => null)) as (T & { error?: string; text?: Text }) | null
  if (!response.ok)
    throw new ApiError(response.status, say(body?.text ?? body?.error ?? t`Der Server antwortet mit HTTP ${response.status}`), body)
  return body as T
}

export async function get<T>(path: string, params?: QueryParams, signal?: AbortSignal): Promise<T> {
  return read<T>(await reach(address(path, params), { signal: signal ?? null }))
}

export async function send<T = { ok: boolean }>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method }
  if (body instanceof FormData) init.body = body
  else {
    init.headers = { 'content-type': 'application/json' }
    init.body = JSON.stringify(body ?? {})
  }
  return read<T>(await reach(`/api/${path}`, init))
}

export async function download(path: string, params: QueryParams, name: string) {
  const response = await reach(address(path, params), {})
  if (!response.ok) await read(response)
  const url = URL.createObjectURL(await response.blob())
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

export const queries: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (error instanceof ApiError && error.status === 401 && query.queryKey[0] !== 'session')
        void queries.invalidateQueries({ queryKey: ['session'] })
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 5000,
      gcTime: 5 * 60_000,
      placeholderData: keepPreviousData,
      refetchOnWindowFocus: true,
      retry: (failures, error) => !(error instanceof ApiError && error.status < 500) && failures < 2,
    },
  },
})

export function useApi<T>(
  path: string,
  params: QueryParams = {},
  options: { every?: number; enabled?: boolean } = {},
): UseQueryResult<T, Error> {
  return useQuery<T, Error>({
    queryKey: [path, params],
    queryFn: ({ signal }) => get<T>(path, params, signal),
    refetchInterval: options.every ?? 60_000,
    enabled: options.enabled ?? true,
  })
}

export const concerns = (path: string, area: string) => path === area || path.startsWith(`${area}/`)

export function useSend<TInput = void, TOutput = { ok: boolean }>(work: (input: TInput) => Promise<TOutput>, touches: string[] = []) {
  const client = useQueryClient()
  return useMutation<TOutput, Error, TInput>({
    mutationFn: work,
    onSettled: () => client.invalidateQueries({ predicate: ({ queryKey }) => touches.some((path) => concerns(String(queryKey[0]), path)) }),
  })
}

export function usePages<T>(path: string, params: QueryParams) {
  const result = useInfiniteQuery({
    queryKey: [path, params],
    queryFn: ({ pageParam, signal }) => get<Page<T>>(path, { ...params, cursor: pageParam }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    refetchInterval: 60_000,
    maxPages: 20,
  })
  const pages = result.data?.pages
  return {
    ...result,
    items: pages?.flatMap((page) => page.items) ?? [],
    total: pages?.[0]?.total ?? null,
  }
}
