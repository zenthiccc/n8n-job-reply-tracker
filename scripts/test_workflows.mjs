#!/usr/bin/env node
// Runs the workflows' Code nodes straight from workflows/*.json on synthetic data (PLAN.md milestone 5 -> Tests).
// No packages needed: node scripts/test_workflows.mjs
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';

const root = new URL('..', import.meta.url);
const workflow = (file) => JSON.parse(readFileSync(new URL(`workflows/${file}`, root)));
const codeOf = (wf, name) => {
  const node = wf.nodes.find((n) => n.name === name);
  assert.ok(node, `node "${name}" missing`);
  return node.parameters.jsCode;
};
// Minimal stand-ins for the n8n globals the nodes use.
const run = (code, { input = [], json = {}, nodes = {} }) => new Function('$input', '$', '$json', code)(
  { all: () => input.map((j) => ({ json: j })) },
  (name) => ({ all: () => (nodes[name] || []).map((j) => ({ json: j })), item: { json: (nodes[name] || [])[0] } }),
  json,
);

let failures = 0;
const test = (name, fn) => {
  try { fn(); console.log(`ok   ${name}`); } catch (e) { failures += 1; console.log(`FAIL ${name}\n     ${e.message}`); }
};

// Replies as "Collect reply" emits them: headers from samples/01-06, employer as the bridge returned it (samples/RESULTS.md).
const EMPLOYER = { '01': 'Brightloop Labs', '02': 'Harbor Pixel Co.', '03': 'Quillstack', '04': 'Tidewater Analytics',
  '05': 'Northpeak', '06': 'LumenReach' };
const sample = (n) => {
  const file = readFileSync(new URL(`samples/`, root).pathname + {
    '01': '01-interview.txt', '02': '02-screening_question-onlinejobs.txt', '03': '03-test_task.txt',
    '04': '04-rejection.txt', '05': '05-offer.txt', '06': '06-other_job_reply.txt' }[n], 'utf8');
  const header = (h) => (file.match(new RegExp(`^${h}: (.*)$`, 'm')) || [])[1] || '';
  const from = header('From');
  const fromAddress = (from.match(/<([^>]+)>/) || [, from])[1].toLowerCase();
  const replyTo = header('Reply-To');
  return { message_id: `m${n}`, sender: fromAddress === 'support@onlinejobs.ph' && replyTo ? replyTo : from,
    from_address: fromAddress, reply_to: replyTo, subject: header('Subject'), employer: EMPLOYER[n], category: 'interview' };
};
const replies = ['01', '02', '03', '04', '05', '06'].map(sample);

// Applications as the Sheets node reads the tab (headers = Form questions + formula columns).
const APPS = [
  { row_number: 2, Timestamp: '2026-12-01 09:00:00', Company: 'Brightloop Labs', Role: 'Automation Specialist', Where: 'Company site', 'Job link': '', 'Contact email': 'Priya@Brightloop.example.com', id: 'A261201090000' },
  { row_number: 3, Timestamp: '2026-12-02 10:00:00', Company: 'Harbor Pixel', Role: 'Workflow Automation VA', Where: 'onlinejobs.ph', 'Job link': 'https://www.onlinejobs.ph/jobseekers/job/123', 'Contact email': '', id: 'A261202100000' },
  { row_number: 4, Timestamp: '2026-12-03 11:00:00', Company: 'Quillstack Inc.', Role: 'AI Automation', Where: 'LinkedIn', 'Job link': 'https://careers.quillstack.example.org/jobs/12', 'Contact email': '', id: 'A261203110000' },
  { row_number: 5, Timestamp: '2026-12-04 12:00:00', Company: 'Tidewater Analytics', Role: 'Junior AI Developer', Where: 'Indeed', 'Job link': '', 'Contact email': 'hr@tidewater.example.net', id: 'A261204120000' },
  { row_number: 6, Timestamp: '2026-12-05 13:00:00', Company: 'Lumen Reach Digital', Role: 'Make.com / n8n Specialist', Where: 'Referral', 'Job link': '', 'Contact email': '', id: 'A261205130000' },
];

const reply = workflow('jrtGmailReplies1.json');
const match = codeOf(reply, 'Match application');
const matchAll = (apps, rs = replies) => run(match, { input: apps, nodes: { 'Collect reply': rs } }).map((i) => i.json);

test('Collect reply flattens the email and the verdict', () => {
  const out = run(codeOf(reply, 'Collect reply'), {
    json: { category: 'offer', confidence: 0.9, employer: 'Northpeak', summary: 's', next_step: 'n' },
    nodes: { 'Normalize + filter': [{ message_id: 'x', received_at: '2026-12-14T12:00:00.000Z', sender: 'Grace <g@northpeak.example.com>',
      from_address: 'g@northpeak.example.com', reply_to: '', subject: 'Offer', body: 'long text', gmail_link: 'https://mail.google.com/mail/u/0/#all/x' }] },
  }).json;
  assert.equal(out.category, 'offer');
  assert.equal(out.sender, 'Grace <g@northpeak.example.com>');
  assert.equal(out.body, undefined, 'body must not travel further than the bridge');
});

test('a failed classification is kept as "unclassified", not dropped', () => {
  const mail = { message_id: 'x', received_at: '2026-12-14T12:00:00.000Z', sender: 'Grace <g@northpeak.example.com>',
    from_address: 'g@northpeak.example.com', reply_to: '', subject: 'Offer', gmail_link: 'https://mail.google.com/mail/u/0/#all/x' };
  const out = run(codeOf(reply, 'Collect reply'), {
    json: { error: { message: 'connect ECONNREFUSED 192.168.65.254:8765' } },
    nodes: { 'Normalize + filter': [mail] },
  }).json;
  assert.equal(out.category, 'unclassified');
  assert.equal(out.subject, 'Offer');
  assert.match(out.summary, /ECONNREFUSED/);
  assert.equal(out.next_step, 'Open the email and sort it by hand.');
  const filter = reply.nodes.find((n) => n.name === 'Job replies only').parameters.conditions.conditions[0].leftValue;
  assert.match(filter, /\?\? 'unclassified'/, 'the filter must let failed items through');
});

test('each sample reply finds its application by the intended rule', () => {
  const got = Object.fromEntries(matchAll(APPS).map((r) => [r.message_id, r.application_id]));
  assert.deepEqual(got, {
    m01: 'A261201090000', // 1: same contact email (case-insensitive)
    m02: 'A261202100000', // 3: onlinejobs.ph relay, employer "Harbor Pixel Co." ~ company "Harbor Pixel"
    m03: 'A261203110000', // 2: sender domain = job link domain
    m04: 'A261204120000', // 2: same domain as contact email, different person
    m05: '',              // no application for Northpeak
    m06: 'A261205130000', // 4: role in the subject
  });
});

test('label is "Company – Role"', () => {
  assert.equal(matchAll(APPS)[0].application, 'Brightloop Labs – Automation Specialist');
});

test('email tie goes to the latest application', () => {
  const twice = [...APPS, { ...APPS[0], row_number: 9, Timestamp: '2026-12-10 08:00:00', Role: 'n8n Developer', id: 'A261210080000' }];
  assert.equal(matchAll(twice)[0].application_id, 'A261210080000');
});

test('two companies matching by name is ambiguous: no match', () => {
  const gmailReply = { ...replies[0], sender: 'Priya <jrt-synthetic-1@zoho.com>', from_address: 'jrt-synthetic-1@zoho.com', subject: 'Quick question' };
  const two = [{ ...APPS[0], 'Contact email': '' }, { ...APPS[0], 'Contact email': '', Role: 'Ops', id: 'A2' }];
  assert.equal(matchAll(two, [gmailReply])[0].application_id, '');
});

test('free-mail and job-board domains never match by domain', () => {
  const r = { ...replies[0], sender: 'x <jrt-synthetic-2@zoho.com>', from_address: 'jrt-synthetic-2@zoho.com', employer: '', subject: 'hello' };
  const apps = [{ ...APPS[0], Company: 'Zed', Role: 'Zed role', 'Contact email': 'jrt-synthetic-3@zoho.com' },
    { ...APPS[1], Company: 'Yon', Role: 'Yon role' }];
  assert.equal(matchAll(apps, [r])[0].application_id, '');
});

test('empty tab, error item and blank rows are ignored', () => {
  assert.equal(matchAll([{}])[0].application_id, '');
  assert.equal(matchAll([{ error: 'Sheet "Applications" not found' }])[0].application, '');
  assert.equal(matchAll([{ row_number: 7, Company: '', Role: '', id: '' }])[1].application_id, '');
});

// Digest
const digest = codeOf(workflow('jrtMorningDigest1.json'), 'Open replies');
const day = (d) => new Date(Date.now() - d * 86400000).toLocaleString('sv-SE', { timeZone: 'Asia/Manila' }).slice(0, 16);
const row = (o) => ({ received_at: day(1), from: 'x', employer: 'Acme', subject: 's', category: 'interview', next_step: '', status: 'new', application: 'Acme – Dev', ...o });

test('digest lists open replies oldest first with age, next step and unmatched flag', () => {
  const [out] = run(digest, { input: [
    row({ employer: 'Brightloop Labs', received_at: day(0), next_step: 'confirm by Wed' }),
    row({ employer: 'Quillstack', category: 'test_task', received_at: day(3), application: '' }),
    row({ employer: 'Done Co', status: 'done' }),
  ] }).map((i) => i.json);
  assert.equal(out.title, '2 open job replies');
  assert.equal(out.message, '• test task – Quillstack (3d) (no application)\n• interview – Brightloop Labs (today): confirm by Wed');
});

test('digest treats a reply linked by hand (application_id only) as matched', () => {
  const [out] = run(digest, { input: [row({ application: '', application_id: 'A261215093000' })] }).map((i) => i.json);
  assert.doesNotMatch(out.message, /no application/);
});

test('digest reads US-style dates too', () => {
  const us = new Date(Date.now() - 2 * 86400000).toLocaleString('en-US', { timeZone: 'Asia/Manila', hour12: false }).replace(',', '');
  const [out] = run(digest, { input: [row({ received_at: us })] }).map((i) => i.json);
  assert.match(out.message, /\(2d\)/);
});

test('digest caps at 10 lines', () => {
  const [out] = run(digest, { input: Array.from({ length: 13 }, (_, i) => row({ employer: `E${i}` })) }).map((i) => i.json);
  assert.equal(out.message.split('\n').length, 11);
  assert.match(out.message, /\+3 more$/);
});

test('digest sends nothing when no reply is open', () => {
  assert.deepEqual(run(digest, { input: [row({ status: 'done' }), row({ status: 'Done' })] }), []);
  assert.deepEqual(run(digest, { input: [] }), []);
});

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
