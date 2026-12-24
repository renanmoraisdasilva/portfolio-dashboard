/**
 * npm run history:rebase              show what would change (nothing is written)
 * npm run history:rebase -- --apply   back the database up, then rewrite `i` and `p`
 *
 * See services/historyRebase.ts. Safe to run again: a second run finds nothing to change.
 */
import { close, init } from './db';
import { applyHistoryRebase, backupDatabase, planHistoryRebase } from './services/historyRebase';

const money = (x: number | null) =>
  x == null ? '—' : `$${x.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

async function main(): Promise<number> {
  const apply = process.argv.includes('--apply');
  await init();
  const plan = await planHistoryRebase();
  console.log(
    `${plan.snapshots} history snapshots; ${plan.changes.length} would change (largest change to net deposits: ${money(plan.maxChange)}).`,
  );
  for (const c of plan.changes.slice(0, 5)) {
    console.log(
      `  ${new Date(c.ts).toISOString().slice(0, 16)}  net deposits ${money(c.oldI)} → ${money(c.newI)}   P/L ${money(c.oldP)} → ${money(c.newP)}`,
    );
  }
  if (plan.changes.length > 5) console.log(`  …and ${plan.changes.length - 5} more`);
  if (plan.changes.length === 0) {
    console.log('Nothing to do.');
    return 0;
  }
  if (!apply) {
    console.log('Dry run: nothing was written. Run again with --apply to back up the database and rewrite these snapshots.');
    return 0;
  }
  const backup = await backupDatabase();
  console.log(`Backed up the database to ${backup}`);
  const written = applyHistoryRebase(plan);
  console.log(`Rewrote ${written} snapshots. Market values were not changed.`);
  return 0;
}

main()
  .then((code) => {
    close();
    process.exit(code);
  })
  .catch((err) => {
    console.error('History rebase failed:', err);
    close();
    process.exit(1);
  });
