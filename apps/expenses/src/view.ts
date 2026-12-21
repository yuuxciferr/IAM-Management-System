export interface Claim {
  id: string;
  sub: string;
  by: string;
  purpose: string;
  amount: number;
  approvedBy: string | null;
}

export interface View {
  name: string;
  sub: string;
  permissions: Set<string>;
  claims: Claim[];
}

const html = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const money = new Intl.NumberFormat('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function page({ name, sub, permissions, claims }: View): string {
  const canSubmit = permissions.has('expenses:submit');
  const canApprove = permissions.has('expenses:approve');
  const visible = claims.filter((c) => canApprove || c.sub === sub);
  const rows = visible
    .map((c) => {
      const pending = canApprove && c.sub !== sub;
      const state = c.approvedBy
        ? `Approved by ${html(c.approvedBy)}`
        : pending
          ? `<form method="post" action="/approve"><input type="hidden" name="id" value="${c.id}"><button class="quiet">Approve</button></form>`
          : 'Waiting for approval';
      return `<tr><td>${html(c.purpose)}</td><td>${html(c.by)}</td><td class="n">${money.format(c.amount)}</td><td>${state}</td></tr>`;
    })
    .join('');

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Expenses</title><style>
:root{color-scheme:light dark;--ink:light-dark(#1f2326,#e8e6e1);--soft:light-dark(#63696d,#a3a19b);--line:light-dark(#dcd8cf,#3a3a37);--paper:light-dark(#fbf9f4,#1b1c1b);--accent:light-dark(#8a4b1f,#e0a06f)}
body{font:16px/1.5 system-ui,sans-serif;color:var(--ink);background:var(--paper);max-width:46rem;margin:0 auto;padding:2.5rem 1.25rem}
header{display:flex;justify-content:space-between;align-items:baseline;gap:1rem;flex-wrap:wrap;margin-bottom:2rem}
h1{font-size:1.5rem;margin:0}h2{font-size:1.05rem;margin:2rem 0 .5rem}p{color:var(--soft);margin:.25rem 0}
form{display:inline}form.new{display:flex;gap:.5rem;flex-wrap:wrap}
input{font:inherit;padding:.45rem .6rem;border:1px solid var(--line);border-radius:4px;background:transparent;color:inherit}
input[name=purpose]{flex:1 1 14rem}input[name=amount]{width:8rem}
button{font:inherit;padding:.45rem .9rem;border:1px solid var(--accent);border-radius:4px;background:var(--accent);color:var(--paper);cursor:pointer}
button.quiet{background:transparent;color:var(--accent);padding:.2rem .6rem}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.55rem .5rem .55rem 0;border-bottom:1px solid var(--line)}th{font-weight:500;color:var(--soft)}
.n{text-align:right;font-variant-numeric:tabular-nums;padding-right:1.5rem}
</style></head><body>
<header><div><h1>Expenses</h1><p>Signed in as ${html(name)}</p></div>
<form method="post" action="/logout"><button class="quiet">Sign out</button></form></header>
${
  canSubmit
    ? `<form class="new" method="post" action="/claims"><input name="purpose" aria-label="Purpose" placeholder="What was it for?" required maxlength="200">
<input name="amount" aria-label="Amount" type="number" min="0.01" step="0.01" placeholder="Amount" required><button>Submit claim</button></form>`
    : '<p>You can sign in, but your roles do not include submitting claims.</p>'
}
<h2>${canApprove ? 'All claims' : 'Your claims'}</h2>
${rows ? `<table><thead><tr><th>Purpose</th><th>Person</th><th class="n">Amount</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>Nothing here yet.</p>'}
<h2>Permissions in your token</h2>
<p>${permissions.size ? [...permissions].sort().map(html).join(', ') : 'None for this application'}</p>
</body></html>`;
}
