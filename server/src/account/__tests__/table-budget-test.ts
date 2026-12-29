import {
  BatchWriteCommand,
  DeleteCommand,
  GetCommand,
  PutCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import {
  DEFAULT_TABLE_UNITS_PER_SECOND,
  replaceTableBudget,
  TableBudget,
  tableUnitsPerSecond,
  withTableBudget,
} from '../tableBudget';

describe('table budget', () => {
  const prev = { ...process.env };

  afterEach(() => {
    process.env = { ...prev };
    replaceTableBudget(null);
  });

  test('falls back when the configured units are missing or not positive', () => {
    delete process.env.DATA_TABLE_READ_UNITS_PER_SEC;
    delete process.env.DATA_TABLE_WRITE_UNITS_PER_SEC;
    expect(tableUnitsPerSecond()).toEqual({
      reads: DEFAULT_TABLE_UNITS_PER_SECOND,
      writes: DEFAULT_TABLE_UNITS_PER_SECOND,
    });
    process.env.DATA_TABLE_READ_UNITS_PER_SEC = '0';
    process.env.DATA_TABLE_WRITE_UNITS_PER_SEC = 'nope';
    expect(tableUnitsPerSecond()).toEqual({
      reads: DEFAULT_TABLE_UNITS_PER_SECOND,
      writes: DEFAULT_TABLE_UNITS_PER_SECOND,
    });
    process.env.DATA_TABLE_READ_UNITS_PER_SEC = '12';
    process.env.DATA_TABLE_WRITE_UNITS_PER_SEC = '8';
    expect(tableUnitsPerSecond()).toEqual({ reads: 12, writes: 8 });
  });

  test('ignores zero units and waits when the window is full', async () => {
    const budget = new TableBudget(1, 1);
    await budget.consumeReads(0);
    await budget.consumeReads(1);
    expect(budget.peaks().reads).toBe(1);
    const started = Date.now();
    await budget.consumeReads(1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1);
    await budget.consumeWrites(1);
    expect(budget.peaks().writes).toBe(1);
    budget.resetPeaks();
    expect(budget.peaks()).toEqual({ reads: 0, writes: 0 });
  });

  test('counts command units and retries a throttle once', async () => {
    replaceTableBudget(new TableBudget(50, 50));
    const send = jest
      .fn()
      .mockRejectedValueOnce(Object.assign(new Error('slow'), { name: 'ThrottlingException' }))
      .mockResolvedValue({ ok: true });
    const db = withTableBudget({ send } as never);

    await expect(db.send(new GetCommand({ TableName: 't', Key: { pk: 'a' } }))).resolves.toEqual({
      ok: true,
    });
    await db.send(new PutCommand({ TableName: 't', Item: { pk: 'a' } }));
    await db.send(new UpdateCommand({ TableName: 't', Key: { pk: 'a' }, UpdateExpression: 'SET a = :a', ExpressionAttributeValues: { ':a': 1 } }));
    await db.send(new DeleteCommand({ TableName: 't', Key: { pk: 'a' } }));
    await db.send(
      new BatchWriteCommand({
        RequestItems: { t: [{ PutRequest: { Item: { pk: 'b' } } }, { DeleteRequest: { Key: { pk: 'a' } } }] },
      })
    );
    await db.send({ constructor: { name: 'OtherCommand' }, input: {} } as never);
    expect(send).toHaveBeenCalled();

    const fail = jest.fn().mockRejectedValue(Object.assign(new Error('nope'), { name: 'OtherError' }));
    await expect(
      withTableBudget({ send: fail } as never).send(new GetCommand({ TableName: 't', Key: { pk: 'a' } }))
    ).rejects.toMatchObject({ name: 'OtherError' });
  });
});
