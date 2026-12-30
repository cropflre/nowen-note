import { relationalStore } from '@kit.ArkData';
import { common } from '@kit.AbilityKit';
import { NativeResult } from './NativeTypes';

interface DatabaseStatement {
  statement: string;
  values?: relationalStore.ValueType[];
}

export interface DatabaseOptions {
  database: string;
  statement?: string;
  statements?: string;
  values?: relationalStore.ValueType[];
  encrypted?: boolean;
  dbNames?: string[];
  set?: DatabaseStatement[];
  transaction?: boolean;
}

// Keep SQL, migrations, account binding and transaction ownership in the shared
// NativeDatabase/Repository. This adapter only supplies the SQLite transport.
export class HarmonyDatabase {
  private stores: Map<string, relationalStore.RdbStore> = new Map();
  private opened: Set<string> = new Set();
  private transactions: Set<string> = new Set();
  private transactionObjects: Map<string, relationalStore.Transaction> = new Map();

  private async begin(name: string, store: relationalStore.RdbStore): Promise<void> {
    if (this.transactions.has(name)) throw new Error("Nested database transaction");
    // API 14+ offers a transaction-bound query connection, unlike the RdbStore reader pool.
    const tx = await store.createTransaction({ transactionType: relationalStore.TransactionType.IMMEDIATE });
    this.transactionObjects.set(name, tx);
    this.transactions.add(name);
  }

  private async finish(name: string, store: relationalStore.RdbStore, commit: boolean): Promise<void> {
    if (!this.transactions.has(name)) return;
    const tx = this.transactionObjects.get(name);
    if (tx) {
      if (commit) await tx.commit(); else await tx.rollback();
    } else {
      throw new Error("Missing active transaction");
    }
    this.transactionObjects.delete(name);
    this.transactions.delete(name);
  }

  private async write(name: string, store: relationalStore.RdbStore, sql: string,
    values: relationalStore.ValueType[]): Promise<relationalStore.ValueType> {
    const tx = this.transactionObjects.get(name);
    if (tx) return await tx.execute(sql, values);
    return await store.execute(sql, values);
  }

  private context: common.UIAbilityContext;
  constructor(context: common.UIAbilityContext) { this.context = context; }

  async call(method: string, options: DatabaseOptions): Promise<NativeResult> {
    if (method === 'getDatabaseList') {
      // Only live stores can hold a transaction from a previous WebView.
      return { values: Array.from(this.stores.keys()) };
    }
    if (method === 'checkConnectionsConsistency') {
      const expected = options.dbNames || [];
      let consistent = expected.every((name: string) => this.stores.has(name));
      for (const name of this.stores.keys()) {
        if (!expected.includes(name)) {
          const store = this.stores.get(name)!;
          await this.finish(name, store, false);
          await store.close(); this.stores.delete(name); this.opened.delete(name); this.transactions.delete(name);
          consistent = false;
        }
      }
      return { result: consistent };
    }
    if (!/^nowen_local_[a-f0-9]{16}$/.test(options.database)) throw new Error('Invalid account database');
    const name = options.database;
    if (method === 'createConnection') {
      if (options.encrypted) throw new Error('Encrypted database mode is not supported');
      if (!this.stores.has(name)) {
        this.stores.set(name, await relationalStore.getRdbStore(this.context, {
          name: name + '.db', securityLevel: relationalStore.SecurityLevel.S1,
        }));
      }
      return {};
    }
    if (method === 'isDBOpen') return { result: this.opened.has(name) };
    const store = this.stores.get(name);
    if (!store) throw new Error('Database connection is not available');
    if (method === 'open') { this.opened.add(name); return {}; }
    if (method === 'close' || method === 'closeConnection') {
      await this.finish(name, store, false);
      await store.close(); this.stores.delete(name); this.opened.delete(name); return {};
    }
    if (!this.opened.has(name)) throw new Error('Database is closed');
    if (method === 'rollbackTransaction') {
      await this.finish(name, store, false);
      return { changes: { changes: 0 } };
    }
    if (method === 'executeSet') {
      const batch = options.set;
      if (!batch || batch.length > 500) throw new Error('Invalid SQLite statement batch');
      // NativeDatabase starts and owns BEGIN IMMEDIATE for deferred writes.
      // Never commit its transaction inside a batch, including on failure.
      const ownTransaction = options.transaction !== false && !this.transactions.has(name);
      if (!ownTransaction && !this.transactions.has(name)) throw new Error('No active database transaction');
      if (ownTransaction) await this.begin(name, store);
      try {
        for (const item of batch) {
          const command = item.statement.trim();
          if (!command || /^(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i.test(command)) {
            throw new Error('Invalid transaction command in SQLite batch');
          }
          await this.write(name, store, item.statement, item.values || []);
        }
        if (ownTransaction) await this.finish(name, store, true);
        return { changes: { changes: 0 } };
      } catch (error) {
        if (ownTransaction) await this.finish(name, store, false);
        throw error as Error;
      }
    }
    const sql = options.statement || options.statements || '';
    const values = options.values || [];
    if (method === 'query') {
      const tx = this.transactionObjects.get(name);
      const result = tx ? await tx.querySql(sql, values) : await store.querySql(sql, values);
      const rows: Record<string, relationalStore.ValueType>[] = [];
      try {
        while (result.goToNextRow()) {
          const row: Record<string, relationalStore.ValueType> = {};
          result.columnNames.forEach((column: string, index: number) => {
            row[column] = result.isColumnNull(index) ? null : result.getValue(index);
          });
          rows.push(row);
        }
      } finally { result.close(); }
      return { values: rows };
    }
    if (method === 'execute' || method === 'run') {
      const command = sql.trim().replace(/;$/, '').toUpperCase();
      if (command === 'BEGIN IMMEDIATE' || command === 'BEGIN') await this.begin(name, store);
      else if (command === 'COMMIT') await this.finish(name, store, true);
      else if (command === 'ROLLBACK') await this.finish(name, store, false);
      else if (method === 'run') {
        // querySql uses the reader pool, so SELECT changes()/last_insert_rowid()
        // there cannot report the preceding writer's result. execute returns
        // the writer's row id for our single-row INSERTs, or affected row count.
        const result = await this.write(name, store, sql, values);
        if (/^(INSERT|REPLACE)\b/.test(command)) {
          const lastId = Number(result);
          return { changes: { changes: lastId >= 0 ? 1 : 0, lastId } };
        }
        return { changes: { changes: typeof result === 'number' ? result : 0 } };
      } else if (this.transactions.has(name)) await this.write(name, store, sql, values);
      else await store.executeSql(sql, values);
      return { changes: { changes: 0 } };
    }
    throw new Error('Unsupported database operation');
  }
}
