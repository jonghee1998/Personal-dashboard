import test from 'node:test';
import assert from 'node:assert/strict';
import {datasetFor,latestSourceTime,datasets} from '../lib/sync-audit.ts';

test('sync audit datasets schema matches expected categories', () => {
  assert.equal(datasets.length, 9);
  assert.ok(datasets.includes('transactions'));
  assert.ok(datasets.includes('points'));
  assert.ok(datasets.includes('applications'));
  assert.ok(datasets.includes('subscriptions'));
});

test('datasetFor resolves correct dataset for business kinds', () => {
  assert.equal(datasetFor({kind: 'transaction'}), 'transactions');
  assert.equal(datasetFor({kind: 'settlement'}), 'settlements');
  assert.equal(datasetFor({kind: 'news'}), 'news');
  assert.equal(datasetFor({kind: 'task'}), 'tasks');
  assert.equal(datasetFor({kind: 'event'}), 'events');
  assert.equal(datasetFor({kind: 'journal'}), 'journal');
  assert.equal(datasetFor({kind: 'benefit', category: 'points'}), 'points');
  assert.equal(datasetFor({kind: 'benefit', category: 'ai_subscription'}), 'subscriptions');
  assert.equal(datasetFor({kind: 'benefit', category: '교통지원'}), 'applications');
  assert.equal(datasetFor({kind: 'benefit', category: null}), 'applications');
  assert.equal(datasetFor({kind: 'unknown'}), null);
});

test('latestSourceTime returns newest valid as_of date', () => {
  const rows = [
    {metadata: {as_of: '2026-11-12T07:00:00+09:00'}},
    {metadata: {as_of: '2026-11-12T08:30:00+09:00'}},
    {metadata: {as_of: '2026-11-12T06:15:00+09:00'}},
    {metadata: {as_of: null}},
    {metadata: {as_of: 'invalid-date'}},
    {}
  ];
  assert.equal(latestSourceTime(rows), '2026-11-12T08:30:00+09:00');
});

const both = (a, b, expected) => {
  assert.equal(latestSourceTime([{metadata: {as_of: a}}, {metadata: {as_of: b}}]), expected);
  assert.equal(latestSourceTime([{metadata: {as_of: b}}, {metadata: {as_of: a}}]), expected);
};

test('latestSourceTime compares microseconds regardless of input order', () => {
  both('2026-01-01T09:00:00+00:00', '2026-01-01T09:00:00.000001+00:00', '2026-01-01T09:00:00.000001+00:00');
  both('2026-01-01T09:00:00.5+00:00', '2026-01-01T09:00:00.500001+00:00', '2026-01-01T09:00:00.500001+00:00');
});

test('latestSourceTime compares offsets and equal instants regardless of input order', () => {
  both('2026-01-01T18:00:00.000001+09:00', '2026-01-01T09:00:00.000002Z', '2026-01-01T09:00:00.000002Z');
  both('2026-01-01T18:00:00+09:00', '2026-01-01T09:00:00+00:00', '2026-01-01T18:00:00+09:00');
});

test('latestSourceTime skips invalid values without throwing', () => {
  const rows = [
    {metadata: {as_of: null}}, {metadata: {as_of: 1}}, {metadata: {as_of: ''}}, {metadata: {as_of: 'not-a-time'}},
    {}, {metadata: null}, {metadata: {as_of: '2026-01-01T09:00:00+00:00'}}, {metadata: {as_of: '2026-01-01T10:00:00+00:00'}}
  ];
  assert.equal(latestSourceTime(rows), '2026-01-01T10:00:00+00:00');
  assert.equal(latestSourceTime([{metadata: null}]), null);
  assert.equal(latestSourceTime([{metadata: null}, {}, {metadata: {as_of: 1}}, {metadata: {as_of: 'not-a-time'}}]), null);
});

test('latestSourceTime returns null when no valid as_of exists', () => {
  assert.equal(latestSourceTime([]), null);
  assert.equal(latestSourceTime([{metadata: {}}, {metadata: {as_of: null}}]), null);
});
