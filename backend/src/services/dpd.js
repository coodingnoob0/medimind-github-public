import { Meilisearch } from 'meilisearch';
import { DpdDrug } from '../models/index.js';
import { env } from '../config/env.js';
import { logger } from '../utils/logger.js';

// Health Canada Drug Product Database: cached in Mongo by the weekly
// dpd-sync job, indexed into Meilisearch for autocomplete. Only human
// products that are marketed or approved are kept.

const DPD_BASE = 'https://health-products.canada.ca/api/drug';
const KEEP_STATUSES = new Set(['Marketed', 'Approved']);
const INDEX = 'dpd_drugs';

let meili;
export function meiliClient() {
  if (!env.meili.host) return null;
  meili ??= new Meilisearch({ host: env.meili.host, apiKey: env.meili.apiKey });
  return meili;
}

async function fetchJson(endpoint) {
  const res = await fetch(`${DPD_BASE}/${endpoint}/?lang=en&type=json`, { signal: AbortSignal.timeout(5 * 60 * 1000) });
  if (!res.ok) throw new Error(`DPD ${endpoint} returned ${res.status}`);
  return res.json();
}

const groupBy = (rows, fn) => {
  const map = new Map();
  for (const row of rows) {
    const key = row.drug_code;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(fn(row));
  }
  return map;
};

export async function syncDpd() {
  logger.info('DPD sync starting');
  const [products, statuses, forms, routes, ingredients] = await Promise.all([
    fetchJson('drugproduct'),
    fetchJson('status'),
    fetchJson('form'),
    fetchJson('route'),
    fetchJson('activeingredient'),
  ]);
  const statusByCode = new Map(statuses.map((s) => [s.drug_code, s.status]));
  const formsByCode = groupBy(forms, (f) => f.pharmaceutical_form_name);
  const routesByCode = groupBy(routes, (r) => r.route_of_administration_name);
  const ingByCode = groupBy(ingredients, (i) => ({ name: i.ingredient_name, strength: i.strength, unit: i.strength_unit }));

  const syncedAt = new Date();
  const docs = products
    .filter((p) => p.class_name === 'Human' && KEEP_STATUSES.has(statusByCode.get(p.drug_code)))
    .map((p) => ({
      drugCode: p.drug_code,
      din: p.drug_identification_number,
      brandName: p.brand_name,
      company: p.company_name,
      classDescription: p.class_name,
      status: statusByCode.get(p.drug_code),
      dosageForms: formsByCode.get(p.drug_code) || [],
      routes: routesByCode.get(p.drug_code) || [],
      ingredients: ingByCode.get(p.drug_code) || [],
      syncedAt,
    }));

  for (let i = 0; i < docs.length; i += 1000) {
    await DpdDrug.bulkWrite(
      docs.slice(i, i + 1000).map((d) => ({
        updateOne: { filter: { drugCode: d.drugCode }, update: { $set: d }, upsert: true },
      })),
      { ordered: false },
    );
  }
  // Products no longer marketed/approved drop out of the cache.
  await DpdDrug.deleteMany({ syncedAt: { $lt: syncedAt } });
  logger.info(`DPD sync stored ${docs.length} products`);
  await reindexSearch();
  return docs.length;
}

function toSearchDoc(d) {
  return {
    id: d.drugCode,
    drugCode: d.drugCode,
    din: d.din,
    brandName: d.brandName,
    ingredientNames: d.ingredients.map((i) => i.name),
    strengths: d.ingredients.map((i) => `${i.strength} ${i.unit}`.trim()),
    dosageForms: d.dosageForms,
    routes: d.routes,
    company: d.company,
  };
}

export async function reindexSearch() {
  const client = meiliClient();
  if (!client) return;
  const index = client.index(INDEX);
  await client.createIndex(INDEX, { primaryKey: 'id' }).catch(() => {});
  await index.updateSettings({
    searchableAttributes: ['brandName', 'ingredientNames', 'din'],
    displayedAttributes: ['*'],
  });
  const all = await DpdDrug.find().lean();
  for (let i = 0; i < all.length; i += 5000) {
    await index.addDocuments(all.slice(i, i + 5000).map(toSearchDoc));
  }
  logger.info(`Meilisearch indexing queued for ${all.length} products`);
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Autocomplete. Meilisearch when available (typo-tolerant), otherwise a
// prefix match against the Mongo cache.
export async function searchDrugs(q, limit = 10) {
  const client = meiliClient();
  if (client) {
    try {
      const result = await client.index(INDEX).search(q, { limit });
      return result.hits.map(({ drugCode, din, brandName, ingredientNames, strengths, dosageForms, company }) => ({
        drugCode, din, brandName, ingredientNames, strengths, dosageForms, company,
      }));
    } catch (err) {
      logger.warn('Meilisearch unavailable, falling back to Mongo', { error: err.message });
    }
  }
  const re = new RegExp(`^${escapeRegex(q)}`, 'i');
  const rows = await DpdDrug.find({ $or: [{ brandName: re }, { 'ingredients.name': re }, { din: q }] })
    .limit(limit)
    .lean();
  return rows.map((d) => {
    const s = toSearchDoc(d);
    delete s.id;
    delete s.routes;
    return s;
  });
}

export async function getDrug(drugCode) {
  const d = await DpdDrug.findOne({ drugCode }).lean();
  if (!d) return null;
  return {
    ...toSearchDoc(d),
    // DPD has no plain-language side-effect data; link to the official
    // product page (which carries the product monograph) instead.
    productInfoUrl: `https://health-products.canada.ca/dpd-bdpp/info?lang=eng&code=${d.drugCode}`,
  };
}
