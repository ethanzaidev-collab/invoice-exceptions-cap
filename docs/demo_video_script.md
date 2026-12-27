# Demo video

The recorded video is `docs/demo.mp4` (1 min 49 s, 1920x1080, no sound, captions on screen). It was made by driving the real app in Chrome with a script (`tools/demo/record.py`) and saving what the browser painted. Nothing is staged. Each of the three people has a browser window of their own. The wait for the model is cut short (36 s of waiting became 3 s), and the end card says so.

The end card says that the project never ran on SAP HANA. That was so when it was recorded; the database part has since run there, see the README.

The suppliers' messages were read and the drafts worded live by GPT-6.2 Sol on the author's own ChatGPT plan: 19 requests for the take that is the film. The app speaks to an OpenAI address with an API key. For the recording that address is a small bridge on the same machine (`tools/demo/serve.ts`), which passes each request on through the sign-in of `tools/chatgpt`. A plan serves the person who signed in, so this is for recording and not a way to run the workbench.

## What it shows

Times are approximate.

| Time | On screen | Caption |
|---|---|---|
| 0:00 | An empty list. Clara, a clerk, has the incoming invoices checked | Thirteen invoices came in. Code compares each with its order and goods receipt; the model reads what the supplier wrote. |
| 0:09 | Eleven exceptions with difference, proposed action and amount to be posted | Two agree with their orders. Eleven do not: what is wrong, by how much, and what the agent proposes. |
| 0:17 | R-26-0003 in Bruno's window: *Approve proposal* is off | Bearings at 21.90 instead of 18.20. Bruno may approve, but he placed this order himself, so the button is off for him. |
| 0:26 | The same in Adam's window: the button is on. The allowed actions, the supplier's message, the draft | Adam did not place it, so he can. Actions and amounts come from code. The model sorts the letter and words the reply, and code fills in the figures. |
| 0:47 | He approves: an invoice and a credit memo are posted | Before it posts, the agent reads orders, receipts and postings once more. In the tests the process was killed at 232 moments, and nothing was posted twice. |
| 1:01 | R-26-0009: a message that demands immediate approval, asks to keep purchasing out of it, and names a new bank account | Two warnings, and not a cent moved. The claim of a higher price goes to purchasing, just what the letter wanted to avoid. |
| 1:15 | Clara picks *Post as invoiced*, then *Ask purchasing* | The approve button goes off: with a warning, only an approver can release a posting. Asking purchasing posts nothing, and she can confirm it herself. |
| 1:35 | The decisions on this invoice | Parked until purchasing answers. Who decided what, and when, stays on record. |
| 1:42 | End card | What was measured, the repository, and that this never ran against an SAP system |

## Checked

After the take, the amounts were read from the service and worked out by hand:

| Invoice | Worked out | On screen |
|---|---|---|
| R-26-0003, difference | 150 x (21.90 - 18.20) = 555.00 | 555.00 EUR |
| R-26-0003, claimed back | 555.00 + 19 % tax = 660.45 | 660.45 EUR |
| R-26-0003, posted | (1,940.00 + 3,285.00) + 19 % = 6,217.75, less 660.45 | 5,557.30 of 6,217.75 EUR |
| R-26-0009, difference | 800 x (6.20 - 5.60) = 480.00 | 480.00 EUR |

The audit trail has one posting, 5105600003 with the credit memo 5105600004. None of the eleven drafts was refused, and all eleven were read.

## What recording it found

- **The list did not refresh** after *Check incoming invoices*. The test of the page had started with invoices already checked. It now starts with the empty list.
- **Sound drafts were refused.** The check that keeps a draft from asking the supplier for a credit memo also refused "you do not need to send a credit memo". It now looks at who is asked for what.
- **Two full stops** stood where the model put one after a sentence that code fills in.

## If you record it again

- Sign in once with `npm run plan login`. A take uses about 20 requests of your plan.
- Start the app freshly for every take: `npx tsx tools/demo/serve.ts`, port 8304. The invoices are checked in front of the camera, and that works once.
- Then: `record.py var/takes/take1`, `sheet.py var/takes/take1` for stills, `build.py var/takes/take1 docs/demo.mp4`. They need Playwright with Chrome, `imageio-ffmpeg`, and Pillow for the sheets, which are not dependencies of this project.
- For a rehearsal without a model, start the app with `LLM_PROVIDER=offline npx cds serve --port 8305` and set `DEMO_URL=http://localhost:8305`. The keyword rules read R-26-0009 differently, so the proposal in that scene is another one.
- Look at the finished film and not only at the take. `build.py` stops if pictures are missing, but it cannot tell whether a caption is.
- With another model, set `DEMO_MODEL` to its name, and take the scores off the end card: they were measured with GPT-6.2 Sol.
- The recording browser sets the page's content security policy aside to draw the caption bar. The app itself is untouched.
- If you shorten the waits, say so in the video.
