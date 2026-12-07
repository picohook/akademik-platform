// Membership of the shared (global) collections: which shared works a shared collection holds.
//
// A shared collection (collections.tenant_id is null) is visible to every institution, so what it
// contains is content for all of them. The app's own database role may not write such rows (migration
// 022); the catalogue role may, and only rows whose tenant_id is null. These two functions run on the
// catalogue pool and add one more rule of their own: only a SHARED work can be put into a shared
// collection. A work owned by one institution would otherwise appear in the membership every
// institution reads, and the work itself would still be refused to them - a leak of its identity.
//
// Both are called after server.mjs has checked that the caller is a platform administrator.

// `beforeCommit(result)` runs after the change is made and before it is committed, only when something
// actually changed. If it throws, the change is rolled back: the caller uses it to write the audit row,
// so a membership change cannot be committed without its audit record.
const withClient = async (catalogPool, work, beforeCommit, changed) => {
  const client = await catalogPool.connect();
  try {
    await client.query('begin');
    const result = await work(client);
    if (beforeCommit && changed.includes(result.status)) await beforeCommit(result);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
};

const sharedCollection = async (client, collectionId) => (await client.query(
  'select id, title from collections where id = $1 and tenant_id is null for update',
  [collectionId],
)).rows[0] || null;

// -> { status: 'added' | 'exists' | 'collection_not_found' | 'work_not_found' | 'limit', title? }
export async function addSharedCollectionWork({ catalogPool, collectionId, workId, max, beforeCommit }) {
  return withClient(catalogPool, async (client) => {
    // `for update` on the collection serialises two additions to the same collection, so the
    // count below cannot be passed by both.
    const collection = await sharedCollection(client, collectionId);
    if (!collection) return { status: 'collection_not_found' };
    const work = (await client.query(
      'select id, title from works where id = $1 and tenant_id is null and withdrawn_at is null',
      [workId],
    )).rows[0];
    if (!work) return { status: 'work_not_found' };
    const existing = (await client.query(
      'select 1 from collection_items where collection_id = $1 and work_id = $2',
      [collectionId, workId],
    )).rowCount;
    if (existing) return { status: 'exists', collectionTitle: collection.title, workTitle: work.title };
    const count = (await client.query(
      'select count(*)::int as n from collection_items where collection_id = $1',
      [collectionId],
    )).rows[0].n;
    if (count >= max) return { status: 'limit' };
    await client.query(
      `insert into collection_items (collection_id, work_id, tenant_id, position)
       values ($1, $2, null, 0) on conflict (collection_id, work_id) do nothing`,
      [collectionId, workId],
    );
    return { status: 'added', collectionTitle: collection.title, workTitle: work.title };
  }, beforeCommit, ['added']);
}

// -> { status: 'removed' | 'collection_not_found' | 'item_not_found' }
export async function removeSharedCollectionWork({ catalogPool, collectionId, workId, beforeCommit }) {
  return withClient(catalogPool, async (client) => {
    const collection = await sharedCollection(client, collectionId);
    if (!collection) return { status: 'collection_not_found' };
    const removed = await client.query(
      'delete from collection_items where collection_id = $1 and work_id = $2 and tenant_id is null',
      [collectionId, workId],
    );
    if (!removed.rowCount) return { status: 'item_not_found' };
    const work = (await client.query('select title from works where id = $1', [workId])).rows[0];
    return { status: 'removed', collectionTitle: collection.title, workTitle: work?.title || null };
  }, beforeCommit, ['removed']);
}

// Is this collection shared? Read with the app's own pool/client (RLS shows global rows to everyone).
export async function collectionIsShared(client, collectionId) {
  return (await client.query('select 1 from collections where id = $1 and tenant_id is null', [collectionId])).rowCount > 0;
}
