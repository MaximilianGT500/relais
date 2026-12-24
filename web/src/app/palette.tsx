import { Dialog as BaseDialog } from '@base-ui/react/dialog'
import { useNavigate } from '@tanstack/react-router'
import { useDeferredValue, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { DeliveryItem, Page } from '@shared/types.ts'
import type { MailboxOverview } from '@shared/views.ts'
import { useApi } from '../lib/api.ts'
import { stamp } from '../lib/format.ts'
import { t } from '../lib/i18n.ts'
import type { Search } from '../lib/search.ts'
import { cx } from '../ui/cx.ts'
import { StatusMark } from '../ui/marks.tsx'
import { PAGES, SECTIONS } from './nav.ts'

interface Hit {
  id: string
  group: string
  label: React.ReactNode
  note?: React.ReactNode
  to: string
  search?: Search
}

const matches = (words: string, text: string) =>
  text
    .toLowerCase()
    .split(/\s+/)
    .every((part) => words.toLowerCase().includes(part))

export function Palette({ open, onClose, range }: { open: boolean; onClose: () => void; range: string | undefined }) {
  return (
    <BaseDialog.Root open={open} onOpenChange={(next) => !next && onClose()}>
      <BaseDialog.Portal>
        <BaseDialog.Backdrop className="fixed inset-0 z-50 bg-black/70 transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <BaseDialog.Popup className="fixed top-[12vh] left-1/2 z-50 w-[calc(100%-2rem)] max-w-[620px] -translate-x-1/2 overflow-hidden rounded-lg border border-edge bg-sheet shadow-2xl shadow-black outline-hidden transition-opacity duration-100 data-ending-style:opacity-0 data-starting-style:opacity-0">
          <BaseDialog.Title className="sr-only">{t`Suche`}</BaseDialog.Title>
          <Finder onClose={onClose} range={range} />
        </BaseDialog.Popup>
      </BaseDialog.Portal>
    </BaseDialog.Root>
  )
}

function Finder({ onClose, range }: { onClose: () => void; range: string | undefined }) {
  const navigate = useNavigate()
  const [text, setText] = useState('')
  const [active, setActive] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)
  const query = useDeferredValue(text.trim())
  const deep = query.length >= 3
  const deliveries = useApi<Page<DeliveryItem>>('deliveries', { q: query, range: '30d', limit: 7 }, { enabled: deep })
  const mailboxes = useApi<MailboxOverview>('mailboxes', {}, { enabled: deep })

  const hits = useMemo<Hit[]>(() => {
    const keep: Search = range ? { range } : {}
    const pages = PAGES.filter((page) => !query || matches(`${page.title} ${page.words ?? ''}`, query)).map((page): Hit => ({
      id: page.to,
      group: t`Seiten`,
      label: page.title,
      to: page.to,
      search: keep,
    }))
    if (!query) return pages
    const sections = SECTIONS.filter((section) => matches(`${section.title} ${section.words ?? ''}`, query)).map((section): Hit => ({
      id: `settings-${section.id}`,
      group: t`Einstellungen`,
      label: section.title,
      to: '/einstellungen',
      search: { section: section.id },
    }))
    const found = deep
      ? (deliveries.data?.items ?? []).map((item): Hit => ({
          id: `delivery-${item.id}`,
          group: t`Nachrichten der letzten 30 Tage`,
          label: (
            <span className="flex min-w-0 items-center gap-3">
              <StatusMark status={item.status} label={false} />
              <span className="truncate">{item.rcpt}</span>
              <span className="truncate text-faint">{item.subject ?? t`Ohne Betreff`}</span>
            </span>
          ),
          note: stamp(item.at),
          to: '/nachrichten',
          search: { range: '30d', q: query, m: String(item.message) },
        }))
      : []
    const boxes = deep
      ? (mailboxes.data?.mailboxes ?? [])
          .filter((box) => matches(`${box.address} ${box.name}`, query))
          .slice(0, 5)
          .map((box): Hit => ({
            id: `box-${box.address}`,
            group: t`Postfächer`,
            label: box.address,
            note: box.name,
            to: '/postfaecher',
            search: { q: box.address },
          }))
      : []
    const all: Hit[] = deep
      ? [
          {
            id: 'all',
            group: t`Suche`,
            label: t`Alle Nachrichten mit „${query}“ zeigen`,
            to: '/nachrichten',
            search: { ...keep, q: query },
          },
          { id: 'recipients', group: t`Suche`, label: t`Empfänger mit „${query}“ zeigen`, to: '/empfaenger', search: { q: query } },
        ]
      : []
    return [...found, ...all, ...boxes, ...pages, ...sections]
  }, [query, deep, deliveries.data, mailboxes.data, range])

  useEffect(() => setActive(0), [query])
  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
  }, [active])

  const go = (hit: Hit | undefined) => {
    if (!hit) return
    onClose()
    void navigate({ to: hit.to, search: (hit.search ?? {}) as never })
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.key === 'ArrowDown') setActive((before) => Math.min(hits.length - 1, before + 1))
    else if (event.key === 'ArrowUp') setActive((before) => Math.max(0, before - 1))
    else if (event.key === 'Enter') go(hits[active])
    else return
    event.preventDefault()
  }

  return (
    <>
      <input
        autoFocus
        role="combobox"
        aria-expanded="true"
        aria-controls="palette-list"
        aria-activedescendant={hits[active] ? `hit-${hits[active].id}` : undefined}
        aria-label={t`Seite, Adresse, Betreff oder ID suchen`}
        placeholder={t`Seite, Adresse, Betreff oder ID suchen`}
        spellCheck={false}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKey}
        className="h-13 w-full border-b border-line bg-transparent px-5 text-base outline-hidden placeholder:text-faint"
      />
      <div ref={listRef} id="palette-list" role="listbox" aria-label={t`Treffer`} className="max-h-[min(420px,56vh)] overflow-y-auto p-2">
        {hits.map((hit, index) => (
          <div key={hit.id}>
            {hits[index - 1]?.group !== hit.group && (
              <div className={cx('px-3 pb-1.5 text-xs text-faint', index === 0 ? 'pt-1' : 'pt-4')}>{hit.group}</div>
            )}
            <div
              id={`hit-${hit.id}`}
              role="option"
              aria-selected={index === active}
              onPointerMove={() => setActive(index)}
              onClick={() => go(hit)}
              className={cx(
                'flex cursor-pointer items-center justify-between gap-4 rounded-md px-3 py-2 text-sm',
                index === active && 'bg-raise',
              )}
            >
              <span className="min-w-0 truncate">{hit.label}</span>
              {hit.note && <span className="num max-w-[45%] shrink-0 truncate text-xs text-faint">{hit.note}</span>}
            </div>
          </div>
        ))}
        {hits.length === 0 && <p className="px-3 py-6 text-sm text-soft">{t`Nichts gefunden.`}</p>}
      </div>
    </>
  )
}
