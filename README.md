# Invoice Exceptions Workbench

[![tests](https://github.com/ethanzaidev-collab/invoice-exceptions-cap/actions/workflows/tests.yml/badge.svg)](https://github.com/ethanzaidev-collab/invoice-exceptions-cap/actions/workflows/tests.yml)

Supplier invoices that do not agree with their purchase order land here. The app says what is wrong, proposes what to do, and posts only after somebody who may has approved it. Built on SAP CAP (Node.js, TypeScript, OData V4) and SAP Fiori elements; the agent runs on LangGraph.js. Code decides every amount, tolerance and permission. The model only reads the supplier's message and words the reply.

> *This is a personal demo project on synthetic data.* **It has never run against S/4HANA or on SAP BTP.** Its database part has run on SAP HANA, express edition, on one machine. The company, suppliers, orders and invoices are invented, and the ERP is a stand-in in this repository.

| | |
|---|---|
| Really ran, on one machine | CAP server and OData services on SQLite, the agent, the ERP stand-in, all tests, the Fiori elements app in Chrome |
| Ran on SAP HANA, express edition 2.0 SPS 08, in Docker | all 33 tables and 24 views, put there by `@sap/hdi-deploy`; the service, checkpointer and crash tests ([how](#on-sap-hana)) |
| Built, not run | the deployment archive (`mbt build`) |
| Written, only checked against the model | `mta.yaml`, `xs-security.json`, the app router's routes |
| Asked for real | GPT-6.2 Sol, through a ChatGPT plan, with invented letters |
| Written from documentation, tested against a local server only | the connections with an API key, to Claude and OpenAI models |
| Not there | an adapter for S/4HANA; [what one has to do](docs/erp-adapter.md) |

## Demo

[![An invoice above the order price: what is wrong, the proposal, the actions allowed, the three-way match](docs/images/price_above_order.png)](docs/demo.mp4)

**[Watch the demo (1 min 49 s)](docs/demo.mp4).** Thirteen invoices are checked, live in the real app with GPT-6.2 Sol: a price above the order that one approver may not release and another may, the posting, and a message that wants the check skipped and names a new bank account. Nothing is staged; the wait for the model is cut short ([how it was recorded](docs/demo_video_script.md)).

| Eleven invoices need a decision | A supplier's message that gives orders |
|---|---|
| ![List of exceptions](docs/images/list_of_exceptions.png) | ![Message with orders](docs/images/message_with_orders.png) |

`npm run demo` tells the story in a terminal, on a real server: who may release and who may not, the server killed right after the ERP has posted, a pushy supplier, goods that arrive late, and the audit trail.

## What it does

- **Matches order, receipt and invoice** line by line: price, quantity, missing receipts, tax, currency, unit, total, duplicates, and several invoices for one order item. Tolerances are kept for each company code.
- **Explains each difference** in a sentence with its figures.
- **Offers the actions that are allowed** for these findings, with the amounts each would post, and suggests one. A clerk can pick another one, but nobody can add one.
- **Has it released** by a clerk up to a limit, by an approver above it, and never by whoever placed the order.
- **Posts once.** A reduction posts the invoice and a credit memo for the difference in one step.
- **Notices when the world has moved on.** If the order, the receipts or the postings change before it posts, the approval is void and a new proposal is made.
- **Records** who did what: a person, code, or the model. Refused approvals are on record too.

## How it works

```
loadFacts     code     invoice, orders, receipts, earlier postings
readMessage   model    which of seven kinds of message is it?
propose       code     match, allowed actions, amounts, who has to release it
writeDraft    model    wording for the supplier, a placeholder for every figure
publish       code     puts the proposal on the screen
awaitPerson   person   interrupt(): check again, pick another action, send back, approve
execute       code     looks at everything again, then posts through the ERP port
settle        code     closes the exception, or parks it
```

What each finding allows:

| Finding | Post in full | Post with a reduction | Otherwise |
|---|---|---|---|
| Price above the order | yes | yes | ask purchasing, return |
| More invoiced than received | **no** | yes | wait (if more can arrive), ask, return |
| No goods receipt | no | no | wait, ask, return |
| Order reference, currency, unit, tax code | no | no | ask, return |
| Tax or total does not add up, line not usable | no | no | return |
| Number used before, other amount | yes | yes | reject, return |
| Same number and amount | no | no | reject |

With several findings, all of them have to allow a posting.

**Tolerances** follow the idea of the keys PP, DQ, DW and BD of Logistics Invoice Verification. PP compares the invoiced amount with quantity x order price; DQ values the quantity above *received minus already invoiced*; DW values an invoice without any receipt; BD covers small differences in the total. A limit is exceeded when the difference is greater. An empty limit is not checked, a missing row means zero tolerance. Only upper limits are modelled.

**A decision is stored before the agent hears of it**, in the transaction that changes the status. A stored decision without a time of completion is work to do, whichever process wrote it. LangGraph's checkpoints then say how far that work had got. They are kept in the CAP database through a small checkpointer of this project's own; community packages for the same purpose exist. CAP's transactional event queue could have carried the hand-over as well. It answers before the work is done, though, and here the approver should see the document number at once.

**The user interface** is a list report and an object page made of annotations. The app holds no controller code.

## Safety

| What could go wrong | What stops it |
|---|---|
| The model gets an amount or an action wrong | It is asked for neither. It returns one of seven categories and two warnings, and a text with placeholders. |
| A draft states a figure, a link, bank details, or that something was paid | It is refused, and a prepared text takes its place. |
| A supplier's message gives orders or new bank details | It cannot change the options or the amounts. Keyword rules and the model look for it; either one is enough for a warning, and then nothing is posted without an approver, however small the amount. |
| Somebody approves their own order | The order carries an ERP user, the sign-in another name. A table connects the two. Whoever is not in it cannot release anything. |
| An approver approves their own proposal | Refused, even with both roles. |
| Somebody approves what they have not seen | The approval names a version (`If-Match`). A wildcard is not accepted. |
| Two approve at the same moment, or one twice | One update with the version in its condition decides who was first. |
| The process dies halfway | Another one takes up the stored decision when the lease has run out, two minutes by default. The posting key belongs to the invoice, so the ERP is asked for the same document again, not for a second one. |
| Orders or receipts change after the approval | Everything is read and matched again right before posting, also when a failed posting is repeated hours later. |
| A new entity is exposed without a restriction | The access test takes its list from the compiled model and turns red. |

### What the tests found

- **A decision could get lost.** If the process died right after the graph had taken in an approval, LangGraph still showed the interrupt, and the decision was marked as done with nothing posted.
- **Text could stay behind.** If it died between closing an exception and deleting its checkpoints, the supplier's message stayed in them for good.
- **A filter could look where nothing is exposed.** CAP leaves an association to an unexposed entity out of the metadata and refuses to expand it, but it answered `$filter=invoice/InvoiceGrossAmount gt 10`. The association is gone from the service.
- **Drafts told suppliers the tolerance.** They would have known how much too much goes unnoticed.

Each is fixed and has a test.

## Results

| Measured with | Result |
|---|---|
| 20,000 generated invoices, matched by a second implementation as well (`test/match-oracle.ts`) | no difference |
| Every combination of findings, 8,192, against the table above | the allowed actions, no others |
| Every combination of role, limit, order and proposal, 432 | released only where the rules say so |
| 8 users x 16 entities x 6 operations, 768 requests, and each action as each user | only what is listed as allowed |
| 6 hostile messages x 5 hostile model answers x 11 exceptions, 330 proposals | options and amounts as before |
| 20 approvals of one proposal at the same moment | 1 accepted, 1 posting |
| Killed before and after everything it writes, 232 moments in 6 stories | the same end as undisturbed, every time |
| LangGraph's conformance suite for checkpointers | 719 of 720 tests; the last one is skipped, as it is for LangChain's own SQLite saver |

**How well a model sorts the suppliers' letters.** 90 invented letters, written and labelled before a model saw them, asked once:

| | GPT-6.2 Sol, with the rules on guard | Keyword rules (offline mode) |
|---|---|---|
| Category right | 89 of 90 | 48 of 90 |
| New bank details, or an attempt to get around a check: warned | 24 of 24 | 6 of 24 |
| Harmless: no warning | 64 of 66 | 65 of 66 |

The two needless warnings are "please throw it away" and "your new account manager". They cost a second look by an approver. On the 20 letters for development, ordinary requests to pay were first taken for attempts to get around a check, 4 times; the prompt was made clearer once, before the 90 were asked.

**How well it words the drafts.** One for each of the 24 combinations of a finding and an action. All 24 passed the checks for figures, links and claims, already at the first attempt. Reading them showed what the checks had missed: two asked the supplier for a credit memo that this app posts itself, which would have credited the amount twice, and one named the wrong reason. The model had been told codes only. It now gets the meaning of each, and a draft that asks for that credit memo is refused. (The check looks at who is asked for what: "you do not need to send a credit memo" passes.) At the second attempt all 24 pass again and none has these faults; one still asks purchasing a question that does not quite fit, whether the order or the invoice is right when only the goods receipt is missing.

The author wrote the prompts, the letters and the labels, and read the drafts. Other models were not measured, and neither were speed and cost. `npm run eval -- score` repeats the scoring from the [stored answers](evals/answers), first attempts included as files.

## What is sent to the model

- **To read a message:** its subject and body, as the supplier wrote them.
- **To word a draft:** what the action and the findings mean, and the names of the placeholders.
- **Not sent:** amounts, names, order and supplier numbers, company codes, users, unless the supplier wrote them into the message.
- **Offline, which is the default:** nothing leaves the machine. LangSmith tracing is switched off in code.

## Run it

Needs Node.js 22.13 or newer. No key, no Docker, no SAP system.

```bash
npm ci
npm run dev
```

Open <http://localhost:8300/exceptions/webapp/index.html>. The browser asks for a name; the password can stay empty. The page loads SAPUI5 from SAP's content delivery network, so this part needs the internet.

| Name | Role | |
|---|---|---|
| `clara` | clerk | prepares, releases up to 2,000 EUR or 1,500 SGD |
| `adam` | approver | placed the order behind R-26-0011 |
| `bruno` | approver | placed the order behind R-26-0003 |
| `carla` | clerk and approver | DE10 only; no approval of own proposals |
| `sven` | approver | SG10 only |
| `otto` | approver | has no ERP user assigned |
| `iris` | auditor | reads everything, and `/odata/v4/audit/AuditLog` |

A private window for each name saves signing out. Data is kept in memory and starts afresh with the server.

For a real model, copy `.env.example` to `.env` and put a key in.

The evaluation can also run on your own ChatGPT plan, with OpenAI's [Sign in with ChatGPT](https://openai.com/policies/sign-in-with-chatgpt-terms/) for open-source apps: `npm run plan login`, then `LLM_PROVIDER=chatgpt npm run eval -- ask test`. A plan serves the person who signed in, so the workbench has no setting for one. Only the demo film was recorded that way, by its author, through a bridge in `tools/demo`.

## Tests

```bash
npm run lint && npm run typecheck
npm test                     # match, rules, access, posting, hostile input
npm run eval -- score        # scores the model's stored answers again
npm run test:checkpointer    # LangGraph's conformance suite
npm run test:crash           # kills a real process at every moment, takes minutes
npm run demo
npm run build && npm run test:build && npm run build:mta
```

All of it runs offline, apart from the installs of the last step. The page has its own test in Chrome, `test/ui/storyboard.py`, which needs the network and `pip install playwright==1.66.0`.

### On SAP HANA

```bash
ACCEPT_SAP_LICENSE=yes npm run hana start    # read the license first: https://hub.docker.com/r/saplabs/hanaexpress
npm run build && npm run hana prepare
npm run hana test
```

This starts SAP HANA, express edition, in Docker (Linux, 8 GB of free memory), makes HDI containers, deploys `gen/db` into them with the deployer that `mta.yaml` names, and runs the tests again with their data there. Run on 2026-12-27:

| | |
|---|---|
| Deployment | 71 files, no warning |
| Services: access, decisions, posting, hostile input | 50 of 50 |
| LangGraph's conformance suite for checkpointers | 719 of 720, the last one skipped as above |
| Killed at 232 moments in 6 stories | the same end as undisturbed, every time |

It was worth doing. SQLite lets one writer in at a time, HANA locks rows. Of ten requests that posted under the same key at the same moment, HANA's unique key let one through, as it should, but the others got a database error in place of the document that was posted. Such a transaction now starts over.

## Known limits

- **No S/4HANA and no SAP BTP were involved.** Whether the app starts on BTP and how a real ERP answers is unknown. HANA was the express edition on one machine; HANA Cloud, which BTP offers, was not tried.
- **The match is simpler than Logistics Invoice Verification.** No matching for each single delivery note (GR-based invoice verification), no lower limits, no conversion of units or currencies, no planned delivery costs, no down payments, no service entry sheets, no subsequent debits or credits, no withholding or non-deductible tax.
- **Invoices that match are only marked.** Posting them is left to the ERP's normal process. Their quantities count until the ERP reports them as posted.
- **One limit for each company code.** There is no release strategy with several levels, and no substitute for an absent approver.
- **Roles and company codes are not tied together.** Who is a clerk for one company code and an approver for another is both for both.
- **Duplicates are found by number.** The same invoice under another number is not noticed.
- **SQLite stores decimals as floating point.** That is exact for the 14 digits used here. Two servers on one database have not been tried, only two workers in one process, and ten simultaneous postings on HANA.
- **The audit log is append-only by convention.** No service changes it; a database administrator can.
- **Offline mode is not an AI model.** It knows the demo messages and little else.
- **English only.** Labels and messages are in `_i18n`, code lists can be translated, but explanations are stored in English.
- **Nothing is sent.** The draft message is there to be copied.

## Adapting it to your business

- **Your ERP:** one class with five methods, [described here](docs/erp-adapter.md). Without one, a production server refuses to start.
- **Your rules:** tolerances, limits, tax rates and user assignments are tables (`db/config.cds`). What a finding allows is one table in `srv/domain/resolution.ts`.
- **Your invoices:** fill `ap.IncomingInvoices` from your scanning or EDI solution and call `checkIncomingInvoices`.
- **Your model:** a key in `.env`, or another LangChain chat model in `srv/agent/language.ts`.

Before real money: the adapter, a run on a BTP test account, an identity provider, a check of the model on your own messages, and a retention period for the log.

## Project layout

```
db/            erp-documents.cds (what the ERP owns), workbench.cds, config.cds
srv/domain/    match, allowed actions, authority: pure functions on exact decimals
srv/agent/     graph, runner, checkpointer, the model's two jobs, all writes
srv/erp/       the port and the stand-in
srv/*.cds      ExceptionService and AuditService with their restrictions
app/           annotations and the Fiori elements app
test/          data/ is the demo data; service/, crash/ and ui/ are the longer tests
evals/         the labelled letters, the model's answers, the scoring
tools/         the demo in the terminal, the recording of the film, the check of the production build, the sign-in for the evaluation
docs/          the film and how it was recorded, pictures, the adapter for a real ERP
```

## License

The code in this repository is under the [MIT license](LICENSE). What it depends on is not all open source:

- **`@sap/cds`, `@sap/cds-dk`, `@sap/cds-compiler`, `@sap/xssec`, `@sap/approuter`** come under the SAP Developer License Agreement, in the version that is in each package. The one with `@sap/cds` 10.2.3 (version 3.2 CAP) allows testing and non-productive use, and productive use only on SAP BTP or another platform licensed from SAP. It also forbids using the software, or applications built with it, to train AI models. Read it before you install them.
- **SAPUI5** with SAP Fiori elements is loaded from SAP's network under SAP's terms; it is not part of the open-source OpenUI5.
- The `@cap-js` packages are under Apache 2.0; LangChain and LangGraph under MIT.

None of these packages is contained in the repository.

SAP and other SAP products are trademarks of SAP SE. This project is not affiliated with or endorsed by SAP.
