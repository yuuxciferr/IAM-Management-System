import type { AuditEntry, Page } from '@iam/contracts';
import { ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { api, query, useApi } from '../api.ts';
import { Button, Empty, Loaded, PageHeader, Panel, Search, Select } from '../ui/index.tsx';
import { useToast } from '../ui/toast.tsx';
import { usePages } from './activity.tsx';
import { AuditTable } from './shared.tsx';

export function AuditPage() {
  const toast = useToast();
  const pages = usePages();
  const [search, setSearch] = useState('');
  const [outcome, setOutcome] = useState('');
  const audit = useApi<Page<AuditEntry>>(
    `/audit${query({ search, outcome, before: pages.before, limit: 50 })}`,
  );

  const verify = async () => {
    try {
      const { entries, brokenAt } = await api<{ entries: number; brokenAt: number | null }>('/audit/verify');
      toast(
        brokenAt === null
          ? { kind: 'ok', text: `All ${entries} entries are intact` }
          : { kind: 'error', text: `Entry ${brokenAt} was altered or something before it was removed` },
      );
    } catch (error) {
      toast({ kind: 'error', text: (error as Error).message });
    }
  };

  return (
    <>
      <PageHeader
        title="Audit trail"
        intro="Every change made through this console, including refused attempts. Entries are chained together, so tampering can be detected."
        actions={
          <Button onClick={verify}>
            <ShieldCheck size={16} /> Verify integrity
          </Button>
        }
      />
      <div className="mb-3 flex flex-wrap gap-2">
        <Search
          label="Search person, action or address"
          value={search}
          onChange={(value) => {
            pages.reset();
            setSearch(value);
          }}
        />
        <Select
          aria-label="Outcome"
          value={outcome}
          onChange={(e) => {
            pages.reset();
            setOutcome(e.target.value);
          }}
          className="max-w-40"
        >
          <option value="">Any outcome</option>
          <option value="success">Successful</option>
          <option value="denied">Denied</option>
          <option value="failure">Failed</option>
        </Select>
      </div>
      <Panel>
        <Loaded of={audit}>
          {({ items, next }) => (
            <>
              {items.length === 0 ? <Empty>No entries.</Empty> : <AuditTable entries={items} />}
              {pages.controls(next)}
            </>
          )}
        </Loaded>
      </Panel>
    </>
  );
}
