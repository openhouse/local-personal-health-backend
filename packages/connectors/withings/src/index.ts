import { DB } from '../../../db/src/db';

export function buildWithingsStartUrl(clientId = 'local-client'): string {
  return `https://account.withings.com/oauth2_user/authorize2?response_type=code&client_id=${clientId}`;
}

export function handleWithingsCallback(db: DB, code: string): { connected: boolean } {
  db.prepare('INSERT INTO source_accounts(source_app, account_ref, access_token, refresh_token) VALUES(?,?,?,?)')
    .run('withings', 'local', `code:${code}`, 'stub-refresh');
  return { connected: true };
}

export function runWithingsIncrementalSyncStub(_db: DB): { status: string } {
  return { status: 'stubbed' };
}
