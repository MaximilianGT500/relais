import {
  ChangeResourceRecordSetsCommand,
  ListResourceRecordSetsCommand,
  Route53Client as Route53,
  paginateListHostedZones,
  type Change,
  type ResourceRecordSet,
  type RRType,
} from '@aws-sdk/client-route-53'
import { DNS_PROVIDERS } from '../../../shared/dns.ts'
import { fromZoneText, toZoneText, type PlannedSet } from '../../../shared/records.ts'
import { m } from '../../../shared/speech.ts'
import { describeAws } from '../../services/aws.ts'
import { asciiName, matters, type DnsClient, type ZoneRef } from '../client.ts'
import { zoneSet } from './rrsets.ts'

const decode = (name: string) => name.replace(/\\(\d{3})/g, (_, code: string) => String.fromCharCode(Number.parseInt(code, 8)))

export class Route53Client implements DnsClient {
  readonly #client: Route53

  constructor(id: string, secret: string, endpoint?: string) {
    this.#client = new Route53({
      region: 'us-east-1',
      credentials: { accessKeyId: id, secretAccessKey: secret },
      maxAttempts: 5,
      ...(endpoint ? { endpoint } : {}),
    })
  }

  async #guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work()
    } catch (error) {
      throw describeAws(error)
    }
  }

  zones(candidates: string[]): Promise<ZoneRef[]> {
    return this.#guard(async () => {
      const found: ZoneRef[] = []
      for await (const page of paginateListHostedZones({ client: this.#client, pageSize: 100 }, {})) {
        for (const zone of page.HostedZones ?? []) {
          if (zone.Config?.PrivateZone || !zone.Id || !zone.Name) continue
          found.push({ id: zone.Id.replace('/hostedzone/', ''), name: asciiName(decode(zone.Name)), nameservers: [] })
        }
      }
      for (const zone of found) {
        if (!matters(zone.name, candidates)) continue
        const answer = await this.#client.send(
          new ListResourceRecordSetsCommand({ HostedZoneId: zone.id, StartRecordName: zone.name, StartRecordType: 'NS', MaxItems: 1 }),
        )
        const own = answer.ResourceRecordSets?.find((set) => set.Type === 'NS' && asciiName(decode(set.Name ?? '')) === zone.name)
        zone.nameservers = (own?.ResourceRecords ?? []).map((record) => asciiName(record.Value ?? ''))
      }
      return found
    })
  }

  async #native(zone: ZoneRef): Promise<ResourceRecordSet[]> {
    const found: ResourceRecordSet[] = []
    let next: Partial<ListResourceRecordSetsCommand['input']> = {}
    for (;;) {
      const page = await this.#client.send(new ListResourceRecordSetsCommand({ HostedZoneId: zone.id, MaxItems: 300, ...next }))
      found.push(...(page.ResourceRecordSets ?? []))
      if (!page.IsTruncated) return found
      next = {
        StartRecordName: page.NextRecordName,
        StartRecordType: page.NextRecordType,
        ...(page.NextRecordIdentifier ? { StartRecordIdentifier: page.NextRecordIdentifier } : {}),
      }
    }
  }

  sets(zone: ZoneRef) {
    return this.#guard(async () =>
      (await this.#native(zone)).map((set) => {
        const type = String(set.Type)
        const special = set.AliasTarget
          ? m`Alias-Einträge änderst du in der AWS-Konsole`
          : set.SetIdentifier
            ? m`Einträge mit Routing-Regeln änderst du in der AWS-Konsole`
            : null
        return zoneSet(zone.name, DNS_PROVIDERS.route53.types, {
          name: asciiName(decode(set.Name ?? '')),
          type,
          ttl: set.TTL ?? null,
          values: set.AliasTarget
            ? [`ALIAS ${asciiName(set.AliasTarget.DNSName ?? '')}`]
            : (set.ResourceRecords ?? []).map((record) => fromZoneText(type, record.Value ?? '')),
          locked: special,
        })
      }),
    )
  }

  apply(zone: ZoneRef, changes: PlannedSet[]): Promise<void> {
    return this.#guard(async () => {
      const native = changes.some((change) => change.after.length === 0) ? await this.#native(zone) : []
      const batch = changes.flatMap((change): Change[] => {
        if (change.after.length === 0) {
          const old = native.find((set) => set.Type === change.type && asciiName(decode(set.Name ?? '')) === change.name)
          return old ? [{ Action: 'DELETE', ResourceRecordSet: old }] : []
        }
        return [
          {
            Action: 'UPSERT',
            ResourceRecordSet: {
              Name: `${change.name}.`,
              Type: change.type as RRType,
              TTL: change.ttl ?? 3600,
              ResourceRecords: change.after.map((value) => ({ Value: toZoneText(change.type, value) })),
            },
          },
        ]
      })
      batch.sort((a, b) => (a.Action === 'DELETE' ? 0 : 1) - (b.Action === 'DELETE' ? 0 : 1))
      if (batch.length > 0)
        await this.#client.send(
          new ChangeResourceRecordSetsCommand({ HostedZoneId: zone.id, ChangeBatch: { Comment: 'Relais', Changes: batch } }),
        )
    })
  }

  close() {
    this.#client.destroy()
  }
}
