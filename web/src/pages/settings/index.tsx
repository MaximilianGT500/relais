import { Link } from '@tanstack/react-router'
import type { SettingsOverview } from '@shared/views.ts'
import { SECTIONS } from '../../app/nav.ts'
import { useAdmin } from '../../app/session.tsx'
import { useApi } from '../../lib/api.ts'
import { useFilters } from '../../lib/search.ts'
import { Select } from '../../ui/controls.tsx'
import { cx } from '../../ui/cx.ts'
import { Loaded, Page } from '../../ui/layout.tsx'
import { ChecksPanel, MailcowPanel, ReportsPanel, RoundtripPanel, RspamdPanel, SesPanel } from './connections.tsx'
import { DnsPanel } from './dns.tsx'
import { AccessPanel, AccountPanel, AuditPanel, DataPanel, NoticesPanel, SourcesPanel } from './system.tsx'

function Content({ section, data }: { section: string; data: SettingsOverview }) {
  switch (section) {
    case 'rspamd':
      return <RspamdPanel settings={data.settings} />
    case 'ses':
      return <SesPanel settings={data.settings} />
    case 'dns':
      return <DnsPanel />
    case 'checks':
      return <ChecksPanel settings={data.settings} />
    case 'reports':
      return <ReportsPanel settings={data.settings} />
    case 'roundtrip':
      return <RoundtripPanel settings={data.settings} />
    case 'notices':
      return <NoticesPanel data={data} />
    case 'sources':
      return <SourcesPanel data={data} />
    case 'data':
      return <DataPanel data={data} />
    case 'access':
      return <AccessPanel data={data} />
    case 'audit':
      return <AuditPanel data={data} />
    default:
      return <MailcowPanel settings={data.settings} />
  }
}

export function Settings() {
  const admin = useAdmin()
  const [search, setFilters] = useFilters()
  const sections = admin ? SECTIONS : SECTIONS.filter((entry) => entry.id === 'account')
  const section = sections.some((entry) => entry.id === search.section) ? search.section! : sections[0]!.id
  const settings = useApi<SettingsOverview>('settings', {}, { enabled: admin, every: section === 'sources' ? 5000 : 60_000 })
  return (
    <Page title="Einstellungen">
      <div className="border-t border-line pt-6 lg:grid lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-14">
        <nav aria-label="Bereiche" className="max-lg:hidden">
          <ul className="sticky top-6 grid">
            {sections.map((entry) => (
              <li key={entry.id}>
                <Link
                  to="."
                  search={((before: Record<string, string>) => ({ ...before, section: entry.id })) as never}
                  resetScroll={false}
                  aria-current={entry.id === section ? 'page' : undefined}
                  className={cx(
                    '-mx-2.5 flex h-8 items-center rounded-md px-2.5 text-sm',
                    entry.id === section ? 'bg-raise font-medium' : 'text-soft hover:text-ink',
                  )}
                >
                  {entry.title}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div className="mb-8 lg:hidden">
          <Select
            label="Bereich"
            className="w-full"
            value={section}
            onChange={(value) => setFilters({ section: value })}
            options={sections.map((entry) => ({ value: entry.id, label: entry.title }))}
          />
        </div>
        <div className="min-w-0 pb-10" key={section}>
          {section === 'account' ? (
            <AccountPanel />
          ) : (
            <Loaded query={settings}>{(data) => <Content section={section} data={data} />}</Loaded>
          )}
        </div>
      </div>
    </Page>
  )
}
