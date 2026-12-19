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

// Digest: Open replies -> two Gmail lookups -> Check threads -> (Build digest) + (Answered only -> get my reply -> Format reply update).
const dwf = workflow('jrtMorningDigest1.json');
const openCode = codeOf(dwf, 'Open replies');
const checkCode = codeOf(dwf, 'Check threads');
const buildCode = codeOf(dwf, 'Build digest');
const formatCode = codeOf(dwf, 'Format reply update');
const day = (d) => new Date(Date.now() - d * 86400000).toLocaleString('sv-SE', { timeZone: 'Asia/Manila' }).slice(0, 16);
let nextId = 0;
const row = (o) => ({ received_at: day(1), from: 'x', employer: 'Acme', subject: 's', category: 'interview', next_step: '', status: 'new',
  application: 'Acme – Dev', gmail_link: `https://mail.google.com/mail/u/0/#all/19b2c0ffee${(nextId += 1)}`, ...o });
const failedLookup = () => ({ error: { message: 'Requested entity was not found.' } });
const b64url = (s) => Buffer.from(s, 'utf8').toString('base64url');
// Runs the digest the way n8n does: items cross nodes as JSON; with nothing open the Gmail and downstream nodes never run.
const checkThreads = (rows, threadOf = failedLookup) => {
  const open = JSON.parse(JSON.stringify(run(openCode, { input: rows }).map((i) => i.json)));
  if (!open.length) return [];
  return JSON.parse(JSON.stringify(run(checkCode, { input: open.map(threadOf), nodes: { 'Open replies': open } }).map((i) => i.json)));
};
const digest = (rows, threadOf = failedLookup) => {
  const checked = checkThreads(rows, threadOf);
  if (!checked.length) return [];
  return run(buildCode, { input: checked }).map((i) => i.json);
};
// A Gmail thread (format=minimal) holding the reply, plus your own messages `hours` after it (negative = before).
const HOUR = 3600000;
const thread = (sentHours = [], { labels = ['SENT'] } = {}) => (r) => {
  const at = r.t + 5 * 60000; // Gmail's time is exact; the Sheet's received_at is cut to the minute
  return { id: 't1', messages: [{ id: r.message_id, labelIds: ['INBOX', 'UNREAD'], internalDate: String(at) },
    ...sentHours.map((h, k) => ({ id: `s${k}`, labelIds: labels, internalDate: String(at + h * HOUR) }))] };
};

test('digest lists open replies oldest first with age, next step and unmatched flag', () => {
  const [out] = digest([
    row({ employer: 'Brightloop Labs', received_at: day(0), next_step: 'confirm by Wed' }),
    row({ employer: 'Quillstack', category: 'test_task', received_at: day(3), application: '' }),
    row({ employer: 'Done Co', status: 'done' }),
  ]);
  assert.equal(out.title, '2 open job replies');
  assert.equal(out.message, '• test task – Quillstack (3d) (no application)\n• interview – Brightloop Labs (today): confirm by Wed');
});

test('digest treats a reply linked by hand (application_id only) as matched', () => {
  const [out] = digest([row({ application: '', application_id: 'A261215093000' })]);
  assert.doesNotMatch(out.message, /no application/);
});

test('digest reads US-style dates too', () => {
  const us = new Date(Date.now() - 2 * 86400000).toLocaleString('en-US', { timeZone: 'Asia/Manila', hour12: false }).replace(',', '');
  const [out] = digest([row({ received_at: us })]);
  assert.match(out.message, /\(2d\)/);
});

test('digest caps at 10 lines', () => {
  const [out] = digest(Array.from({ length: 13 }, (_, i) => row({ employer: `E${i}` })));
  assert.equal(out.message.split('\n').length, 11);
  assert.match(out.message, /\+3 more$/);
});

test('digest sends nothing when no reply is open', () => {
  assert.deepEqual(run(openCode, { input: [row({ status: 'done' }), row({ status: 'Done' })] }), []);
  assert.deepEqual(digest([]), []);
});

test('Open replies takes the message id from gmail_link', () => {
  const [a, b] = run(openCode, { input: [row({ gmail_link: 'https://mail.google.com/mail/u/0/#all/19b2abc0123def45' }), row({ gmail_link: '' })] })
    .map((i) => i.json);
  assert.equal(a.message_id, '19b2abc0123def45');
  assert.equal(b.message_id, '');
});

test('digest leaves out a reply you answered later in the same thread', () => {
  const rows = [row({ employer: 'Answered Co' }), row({ employer: 'Waiting Co' })];
  const out = digest(rows, (r) => (r.employer === 'Answered Co' ? thread([2]) : thread([]))(r));
  assert.equal(out[0].title, '1 open job reply');
  assert.equal(out[0].message, '• interview – Waiting Co (1d)\n+1 marked "replied" in the Sheet');
  assert.equal(out[0].answered, 1);
});

test('your message from before the reply (the application itself) does not count', () => {
  const [out] = digest([row({ employer: 'Applied Co' })], thread([-24]));
  assert.match(out.message, /Applied Co/);
  assert.equal(out.answered, 0);
});

test('a draft is not an answer', () => {
  const [out] = digest([row({ employer: 'Draft Co' })], thread([1], { labels: ['DRAFT'] }));
  assert.match(out.message, /Draft Co/);
});

test('a failed Gmail lookup keeps the reply in the digest', () => {
  const [out] = digest([row({ employer: 'Lost Co', gmail_link: '' })]);
  assert.match(out.message, /Lost Co/);
});

test('reply found in thread under another id: falls back to received_at', () => {
  const [out] = digest([row({ employer: 'Moved Co' })], (r) => ({ messages: [{ id: 'other', labelIds: ['SENT'], internalDate: String(r.t + 2 * HOUR) }] }));
  assert.equal(out, undefined, 'answered two hours after received_at, so nothing is left to push');
});

test('everything answered: no push, but Check threads still tags rows for Sheet update', () => {
  const rows = [row({ received_at: '2026-12-18 09:00' }), row({ received_at: '2026-12-18 10:00' })];
  assert.deepEqual(digest(rows, thread([3])), []);
  const checked = checkThreads(rows, thread([4, 1]));
  assert.equal(checked.length, 2);
  assert.equal(checked[0].is_answered, true);
  assert.equal(checked[0].sent_message_id, 's1', 'picks the earliest SENT message after the reply');
  assert.equal(checked[0].replied_at, '2026-12-18 10:05');
});

test('Format reply update extracts plain text and strips wrapped quoted replies', () => {
  const answered = [
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m1', replied_at: '2026-12-19 10:15' },
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m2', replied_at: '2026-12-19 10:20' },
  ];
  const body1 = [
    'Hi Priya,',
    '',
    'Thursday at 10am works great for me! Looking forward to it.',
    '',
    'On Wed, Dec 16, 2026 at 2:15 PM Priya Nair',
    '<priya@brightloop.example.com> wrote:',
    '',
    '> Could you join a 30-minute video call on Thursday?',
  ].join('\r\n');
  const body2 = [
    'Thanks for the update!',
    '',
    'On Thu, Dec 17, 2026 at 1:06\u202fAM Alex Rivera <alex@northpeak.example.com>',
    'wrote:',
    '',
    '> Original message here',
  ].join('\r\n');
  const sentMsg1 = {
    id: 's1',
    snippet: 'fallback snippet',
    payload: {
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'text/plain', filename: 'notes.txt', body: { data: b64url('attachment should be ignored') } },
        {
          mimeType: 'multipart/alternative',
          parts: [
            { mimeType: 'text/plain', body: { data: b64url(body1) } },
            { mimeType: 'text/html', body: { data: b64url('<p>HTML version</p>') } },
          ],
        },
      ],
    },
  };
  const sentMsg2 = { id: 's2', payload: { mimeType: 'text/plain', body: { data: b64url(body2) } } };
  const [out1, out2] = run(formatCode, { input: [sentMsg1, sentMsg2], nodes: { 'Answered only': answered } }).map((i) => i.json);
  assert.deepEqual(out1, {
    gmail_link: 'https://mail.google.com/mail/u/0/#all/m1',
    status: 'replied',
    replied_at: '2026-12-19 10:15',
    my_reply: 'Hi Priya,\n\nThursday at 10am works great for me! Looking forward to it.',
  });
  assert.equal(out2.my_reply, 'Thanks for the update!');
});

test('Format reply update falls back to HTML (stripping gmail_quote) and then snippet', () => {
  const answered = [
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m1', replied_at: '2026-12-19 10:15' },
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m2', replied_at: '2026-12-19 11:00' },
  ];
  const htmlMsg = {
    id: 's1',
    payload: {
      mimeType: 'text/html',
      body: { data: b64url('<div>Sounds good &amp; I&#39;ll be there!</div><div class="gmail_quote">Old message</div>') },
    },
  };
  const snippetMsg = { id: 's2', snippet: 'Thanks&#39; a lot &mdash; sent!', payload: { mimeType: 'multipart/mixed', parts: [] } };
  const out = run(formatCode, { input: [htmlMsg, snippetMsg], nodes: { 'Answered only': answered } }).map((i) => i.json);
  assert.equal(out[0].my_reply, "Sounds good & I'll be there!");
  assert.equal(out[1].my_reply, "Thanks' a lot &mdash; sent!");
});

test('Format reply update caps length, escapes Sheets formula prefixes, and tolerates fetch errors', () => {
  const answered = [
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m1', replied_at: '2026-12-19 10:15' },
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m2', replied_at: '2026-12-19 10:20' },
    { gmail_link: 'https://mail.google.com/mail/u/0/#all/m3', replied_at: '2026-12-19 10:25' },
  ];
  const longText = 'word '.repeat(150);
  const out = run(formatCode, {
    input: [
      { id: 's1', payload: { mimeType: 'text/plain', body: { data: b64url(longText) } } },
      { id: 's2', payload: { mimeType: 'text/plain', body: { data: b64url('+1 sounds great!') } } },
      { error: { message: 'Request failed with status code 500' } },
    ],
    nodes: { 'Answered only': answered },
  }).map((i) => i.json);
  assert.equal(out[0].my_reply.length <= 500, true);
  assert.match(out[0].my_reply, /…$/);
  assert.equal(out[1].my_reply, "'+1 sounds great!");
  assert.deepEqual(out[2], {
    gmail_link: 'https://mail.google.com/mail/u/0/#all/m3',
    status: 'replied',
    replied_at: '2026-12-19 10:25',
    my_reply: '',
  });
});

test('Mark replied in Sheet updates status, replied_at and my_reply matched on gmail_link', () => {
  const node = dwf.nodes.find((n) => n.name === 'Mark replied in Sheet');
  assert.ok(node, 'Mark replied in Sheet node missing');
  assert.equal(node.parameters.operation, 'update');
  assert.equal(node.parameters.columns.mappingMode, 'autoMapInputData');
  assert.deepEqual(node.parameters.columns.matchingColumns, ['gmail_link']);
  assert.equal(node.parameters.options.handlingExtraData, 'insertInNewColumn');
});

console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exit(failures ? 1 : 0);
