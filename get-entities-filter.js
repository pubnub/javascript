#!/usr/bin/env node
'use strict';

/**
 * Playground for getEntities filtering on class `product`.
 *
 * The docs expression is unchanged. Pass it as `filterFast`. On this keyset
 * `filter` still returns [] because the search index has no `name` value.
 *
 *   node get-entities-filter.js
 */

const PubNub = require('./lib/node');

// DataSync keyset (Access Manager + DataSync). Same three values as DS_PUBLISH_KEY,
// DS_SUBSCRIBE_KEY and DS_SECRET_KEY.
const publishKey = 'pub-c-4f743b03-8bcd-47be-96af-862b6585f724';
const subscribeKey = 'sub-c-bd83ac05-432a-4770-828b-40189dbd28eb';
const secretKey = 'sec-c-Y2VlOGUwYWMtZjAxMi00Mjc5LTkxMzctYmZmMjk2ZGEyOGNl';

const PRODUCT_ID = 'product-sneaker-42';
const FILTER = 'name LIKE "*sneaker*" && !(status == "discontinued")';

function client(userId) {
  return new PubNub({
    publishKey,
    subscribeKey,
    secretKey,
    userId,
    heartbeatInterval: 0,
  });
}

function statusCode(error) {
  return error && error.status && error.status.statusCode;
}

function idsOf(response) {
  return (response.data || []).map((entity) => entity.id);
}

async function removeIfPresent(setup, id) {
  try {
    await setup.dataSync.removeEntity({ id });
  } catch (error) {
    if (statusCode(error) !== 404) throw error;
  }
}

async function setupProduct(setup) {
  // await removeIfPresent(setup, PRODUCT_ID);
  // // Probe rows from the expression check. Removed so they do not stay on the keyset.
  // await removeIfPresent(setup, 'product-sneaker-old');
  // await removeIfPresent(setup, 'product-hat-1');

  // const created = await setup.dataSync.createEntity({
  //   id: PRODUCT_ID,
  //   class: 'product',
  //   data: {
  //     classVersion: 1,
  //     payload: { name: 'Retro sneaker', price: 89.99, stock: 12 },
  //   },
  // });
  // console.log('setup: createEntity', created.status, created.data.id, created.data.payload);
}

async function readWithFilter(reader) {
  try {
    const stored = await reader.dataSync.getEntities({ class: 'product' });
    console.log(
      'stored:',
      stored.status,
      stored.data.map((entity) => ({ id: entity.id, status: entity.status, name: entity.payload && entity.payload.name })),
    );

    const response = await reader.dataSync.getEntities({
      class: 'product',
      filterFast: FILTER,
    });
    console.log('filter:', response.status, 'ids', idsOf(response));

    const byId = await reader.dataSync.getEntities({
      class: 'product',
      filter: `id == "${PRODUCT_ID}"`,
    });
    console.log('filter id ==:', byId.status, 'ids', idsOf(byId));

    const nameNull = await reader.dataSync.getEntities({
      class: 'product',
      filter: 'name == null',
    });
    console.log('filter name == null:', nameNull.status, 'ids', idsOf(nameNull));
  } catch (error) {
    console.error('getEntities failed:', error.status && error.status.errorData);
  }
}

async function main() {
  if ([publishKey, subscribeKey, secretKey].some((value) => !value || value.startsWith('YOUR_'))) {
    console.error('Fill in publishKey, subscribeKey and secretKey at the top of get-entities-filter.js.');
    process.exitCode = 1;
    return;
  }

  const setup = client('datasync-setup');
  try {
    await setupProduct(setup);
  } finally {
    setup.destroy();
  }

  const reader = client('datasync-filter');
  try {
    await readWithFilter(reader);
  } finally {
    reader.destroy();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
