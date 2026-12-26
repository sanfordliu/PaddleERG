import type { DynamoDBDocumentClient, QueryCommand, TransactWriteCommand } from '@aws-sdk/lib-dynamodb';
import {
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';

const WINDOW_MS = 1000;

export const DEFAULT_TABLE_UNITS_PER_SECOND = 50;

export function tableUnitsPerSecond(): { reads: number; writes: number } {
  const read = Number(process.env.DATA_TABLE_READ_UNITS_PER_SEC);
  const write = Number(process.env.DATA_TABLE_WRITE_UNITS_PER_SEC);
  return {
    reads: Number.isFinite(read) && read > 0 ? read : DEFAULT_TABLE_UNITS_PER_SECOND,
    writes: Number.isFinite(write) && write > 0 ? write : DEFAULT_TABLE_UNITS_PER_SECOND,
  };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sliding-window limiter for DynamoDB read and write units per second. */
export class TableBudget {
  private readAt: number[] = [];
  private writeAt: number[] = [];
  private peakReads = 0;
  private peakWrites = 0;

  constructor(
    private readonly maxReads: number,
    private readonly maxWrites: number
  ) {}

  resetPeaks(): void {
    this.peakReads = 0;
    this.peakWrites = 0;
    this.readAt = [];
    this.writeAt = [];
  }

  peaks(): { reads: number; writes: number } {
    return { reads: this.peakReads, writes: this.peakWrites };
  }

  private prune(now: number, bucket: number[]): void {
    const cutoff = now - WINDOW_MS;
    while (bucket.length && bucket[0] < cutoff) bucket.shift();
  }

  private async consume(
    bucket: number[],
    max: number,
    units: number,
    peak: 'read' | 'write',
  ): Promise<void> {
    if (units <= 0) return;
    while (true) {
      const now = Date.now();
      this.prune(now, bucket);
      if (bucket.length + units <= max) {
        for (let i = 0; i < units; i++) bucket.push(now);
        if (peak === 'read') this.peakReads = Math.max(this.peakReads, bucket.length);
        else this.peakWrites = Math.max(this.peakWrites, bucket.length);
        return;
      }
      const oldest = bucket[0] ?? now;
      await wait(Math.max(1, oldest + WINDOW_MS - now));
    }
  }

  async consumeReads(units: number): Promise<void> {
    await this.consume(this.readAt, this.maxReads, units, 'read');
  }

  async consumeWrites(units: number): Promise<void> {
    await this.consume(this.writeAt, this.maxWrites, units, 'write');
  }
}

function unitsFor(command: { constructor: { name: string }; input?: Record<string, unknown> }): {
  reads: number;
  writes: number;
} {
  const name = command.constructor.name;
  if (name === 'GetCommand') return { reads: 1, writes: 0 };
  if (name === 'QueryCommand') return { reads: 1, writes: 0 };
  if (name === 'BatchWriteCommand') {
    const items = command.input?.RequestItems as Record<string, { length: number }[]> | undefined;
    const table = items ? Object.keys(items)[0] : undefined;
    const n = table ? (items![table]?.length ?? 0) : 0;
    return { reads: 0, writes: n };
  }
  if (name === 'TransactWriteCommand') {
    const n = (command.input?.TransactItems as unknown[] | undefined)?.length ?? 0;
    return { reads: 0, writes: n };
  }
  if (name === 'PutCommand' || name === 'UpdateCommand' || name === 'DeleteCommand') {
    return { reads: 0, writes: 1 };
  }
  return { reads: 0, writes: 0 };
}

let sharedBudget: TableBudget | null = null;

export function getTableBudget(): TableBudget {
  if (!sharedBudget) {
    const { reads, writes } = tableUnitsPerSecond();
    sharedBudget = new TableBudget(reads, writes);
  }
  return sharedBudget;
}

/** Test-only: replace the process-wide budget (e.g. simulated 50-unit cap). */
export function replaceTableBudget(budget: TableBudget | null): void {
  sharedBudget = budget;
}

const THROTTLE = new Set(['ProvisionedThroughputExceeded', 'ThrottlingException']);

/** Wraps a document client so every call respects the shared table budget and retries throttles. */
export function withTableBudget(db: DynamoDBDocumentClient): DynamoDBDocumentClient {
  const budget = getTableBudget();
  const baseSend = db.send.bind(db);
  const send: DynamoDBDocumentClient['send'] = async (command, options) => {
    const { reads, writes } = unitsFor(command as never);
    await budget.consumeReads(reads);
    await budget.consumeWrites(writes);
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        return await baseSend(command as never, options as never);
      } catch (e) {
        const name = (e as { name?: string }).name ?? '';
        if (!THROTTLE.has(name) || attempt === 7) throw e;
        await wait(2 ** attempt * 40 + Math.random() * 30);
      }
    }
    throw new Error('unreachable');
  };
  return { send } as DynamoDBDocumentClient;
}
