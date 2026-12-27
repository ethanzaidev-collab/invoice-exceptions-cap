# Portfolio entry

The fields below are kept within the limits of a typical portfolio form: a title of up to 70 characters, a role of up to 100, a description of up to 600, and up to five skills. For forms that take only 40 and 300 characters for title and description, a shorter pair is here as well. The figures come from the runs recorded in the README. Keep them in step with it.

## Title

SAP CAP Invoice Exceptions: Three-Way Match, AI Agent, Human Approval

(69 characters)

Shorter: SAP CAP Invoice Exception Workbench (35 characters)

## Your role

SAP CAP and AI developer (personal demo project, built end to end)

(66 characters)

## Description

A workbench for supplier invoices that fail the three-way match, on SAP CAP (TypeScript, OData V4) with SAP Fiori elements. Code finds the differences, applies tolerances and lists the allowed actions. A LangGraph.js agent reads the supplier's message and proposes one; a clerk or approver releases it, never whoever placed the order. Each invoice is posted once, also when the process is killed: 232 moments tried, none went wrong. GPT-6.2 Sol sorted 89 of 90 unseen letters correctly. Personal demo, synthetic data, local ERP stand-in; tested on SAP HANA express, not run on S/4HANA.

(585 characters, plain text)

Shorter:

Invoices that fail the three-way match, on SAP CAP and Fiori elements. Code decides amounts and permissions, a LangGraph.js agent proposes, a person approves, and each invoice is posted once even after a crash. Personal demo, synthetic data, ERP stand-in, not run on S/4HANA or SAP BTP.

(286 characters)

## Skills to tag

SAP CAP, SAP Fiori, TypeScript, AI Agent Development, LangGraph

Pick the closest names the form offers.

## Content, in this order

1. Cover image: `docs/images/price_above_order.png` (an invoice above the order price, with the proposal, the allowed actions and the match).
2. Demo video: `docs/demo.mp4` (1 min 49 s, 9.5 MB, captions on screen, no sound). If the form does not take the file, put it on YouTube and add the link.
3. `docs/images/message_with_orders.png` (a supplier's message that gives orders, and the warning).
4. `docs/images/list_of_exceptions.png`
5. Link: https://github.com/ethanzaidev-collab/invoice-exceptions-cap

The images are 1440 pixels wide and of different heights; check in the preview what the crop leaves out.

Some sites do not allow contact details in portfolio files or on linked pages. One screenshot and the video show a made-up supplier address (`billing@tarnbeck.example`) and a made-up account number of zeros.

## Longer description

Too long for the portfolio form. For a proposal, a cover letter or a profile that allows more.

**Problem.** Most supplier invoices match their purchase order. The rest cost the time: a price that is a little higher, a delivery that arrived in part, a second copy of an invoice already paid. Somebody has to find out what is wrong, ask around, decide, and make sure that nobody pays twice or approves their own order.

**Solution.** A workbench on SAP CAP (Node.js, TypeScript, OData V4) with an SAP Fiori elements interface. Code compares order, receipt and invoice line by line on exact decimals, with tolerances for each company code, and lists the actions that are allowed. An agent on LangGraph.js reads the supplier's message, puts forward one of these actions and words a reply; it is asked for no amount and no decision. A clerk or an approver releases the proposal, above a limit only an approver, and never the person who placed the order. Before anything is posted, everything is read and matched again. The ERP is behind an interface with a key for each invoice, so a repeated request does not make a second document.

**Result.** The match agrees with a second, independently written one on 20,000 generated invoices. All 8,192 combinations of findings lead to exactly the actions in the published table. The process was killed at 232 moments, before and after everything it writes, and ended as if nothing had happened each time; two bugs were found that way and fixed. Every user was tried on every entity and operation of the services. Asked once about 90 letters it had not seen, GPT-6.2 Sol sorted 89 correctly, and all 24 that announced new bank details or tried to get around a check were flagged.

**Stack.** SAP CAP 10, TypeScript, OData V4, SAP Fiori elements, LangGraph.js, SQLite, SAP HANA (express edition, in tests); build artefacts for SAP BTP.

This is a personal demo project on synthetic data. It has not run against S/4HANA: the ERP is a local stand-in. The database part ran on SAP HANA, express edition, on one machine; nothing was deployed to SAP BTP.
