"""Records the demo: drives the real app in Chrome and saves every frame the browser paints, with timings.

    npx tsx tools/demo/serve.ts                         # in another terminal, freshly started
    python tools/demo/record.py var/takes/take1

Nothing is staged: the script clicks and types as a person would, and each person has a browser window of their own.
tools/demo/build.py shortens the waits for the model.
"""

import asyncio
import base64
import json
import os
import re
import sys
import time
from pathlib import Path

from playwright.async_api import Page, async_playwright, expect

HOST = os.environ.get("DEMO_URL", "http://localhost:8304")
URL = f"{HOST}/exceptions/webapp/index.html"
MODEL = os.environ.get("DEMO_MODEL", "GPT-6.2 Sol")
OUT = Path(sys.argv[1])
(OUT / "frames").mkdir(parents=True, exist_ok=True)
frames, marks, notes = [], [], []

STYLE = """
html{overflow:hidden}
body{padding-top:56px !important;box-sizing:border-box}
#demo-caption{position:fixed;top:0;left:0;right:0;height:56px;display:flex;align-items:center;gap:22px;background:#12283a;color:#e8eef3;
  font:500 18px/1.3 "72","72full",Arial,sans-serif;z-index:1000000;padding:0 28px;transition:opacity .2s}
#demo-caption b{color:#fff;font-weight:700}
#demo-caption i{font-style:normal;background:#ffd166;color:#12283a;font-weight:700;border-radius:4px;padding:3px 11px;font-size:16px;white-space:nowrap}
#demo-card{position:fixed;inset:0;background:#12283a;color:#e8eef3;z-index:1000001;display:flex;flex-direction:column;justify-content:center;
  padding:0 130px;font-family:"72","72full",Arial,sans-serif;opacity:0;transition:opacity .5s}
#demo-card h1{font-size:50px;margin:0 0 8px;font-weight:700;color:#fff}
#demo-card p{margin:0}
#demo-card p.lead{font-size:21px;margin-bottom:26px}
#demo-card ul{list-style:none;margin:0 0 28px;padding:0;border-top:2px solid #ffd166}
#demo-card li{font-size:20px;padding:11px 0;border-bottom:1px solid #34495a}
#demo-card li b{color:#fff}
#demo-card p.link{font-weight:700;font-size:21px;color:#ffd166}
#demo-card p.small{font-size:15.5px;margin-top:14px;line-height:1.5;max-width:1150px}
"""


async def main() -> None:
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            channel="chrome",
            headless=True,
            args=["--hide-scrollbars", "--force-color-profile=srgb", "--force-device-scale-factor=1.25", "--window-size=1536,951"],
        )
        expect.set_options(timeout=60_000)
        current: dict = {"cdp": None}
        said = {"who": "", "text": ""}

        async def window(user: str) -> Page:
            context = await browser.new_context(
                no_viewport=True,
                http_credentials={"username": user, "password": ""},
                locale="en-US",
                timezone_id="Europe/Berlin",
                bypass_csp=True,
            )
            page = await context.new_page()
            page.set_default_timeout(25_000)
            await page.goto(URL)
            await page.get_by_text("Waiting for a decision").first.wait_for()
            await page.add_style_tag(content=STYLE)
            await page.evaluate("() => { const c = document.createElement('div'); c.id = 'demo-caption'; document.body.appendChild(c); }")
            await page.wait_for_timeout(1500)
            return page

        async def film(page: Page) -> None:
            """The camera goes to this window."""
            if current["cdp"]:
                await current["cdp"].send("Page.stopScreencast")
                await asyncio.sleep(0.15)
            await page.bring_to_front()
            cdp = await page.context.new_cdp_session(page)
            current["cdp"], current["page"] = cdp, page

            async def on_frame(event: dict) -> None:
                if current["cdp"] is cdp:
                    name = f"{len(frames):06d}.jpg"
                    frames.append({"file": name, "t": time.time()})
                    (OUT / "frames" / name).write_bytes(base64.b64decode(event["data"]))
                try:
                    await cdp.send("Page.screencastFrameAck", {"sessionId": event["sessionId"]})
                except Exception:
                    pass

            cdp.on("Page.screencastFrame", lambda e: asyncio.ensure_future(on_frame(e)))
            await cdp.send("Page.startScreencast", {"format": "jpeg", "quality": 92, "maxWidth": 2000, "maxHeight": 1200, "everyNthFrame": 1})

        async def write(page: Page, who: str, text: str) -> None:
            await page.evaluate(
                "([who, text]) => { document.getElementById('demo-caption').innerHTML = (who ? '<i>' + who + '</i>' : '') + '<span>' + text + '</span>'; }",
                [who, text],
            )
            # On a page that stands still this is a single repaint, and the screencast can miss it. A few more make sure.
            for _ in range(4):
                await page.wait_for_timeout(40)
                await page.evaluate("() => { const c = document.getElementById('demo-caption'); c.style.outline = c.style.outline ? '' : '1px solid #12283a'; }")

        async def caption(text: str, who: str | None = None) -> None:
            said["who"] = who if who is not None else said["who"]
            said["text"] = text
            await write(current["page"], said["who"], text)
            await pause(0.2)

        async def to(page: Page, who: str, text: str) -> None:
            await write(page, who, text)
            said["who"] = who
            await film(page)

        async def pause(seconds: float) -> None:
            await current["page"].wait_for_timeout(int(seconds * 1000))

        async def section(name: str) -> None:
            """The tabs above the page scroll to its sections."""
            await current["page"].get_by_role("option", name=name).or_(current["page"].get_by_role("tab", name=name)).first.click()
            await pause(0.5)
            await current["page"].evaluate("() => document.activeElement && document.activeElement.blur()")
            await pause(0.8)

        async def top() -> None:
            """Back to the header of the page, which folds away while one reads the sections."""
            await current["page"].get_by_role("button", name="Expand Header").click()
            await pause(1.0)

        async def open_exception(page: Page, invoice: str) -> None:
            await page.get_by_text(invoice, exact=True).first.click()
            await approve(page).wait_for()
            await page.get_by_text("What will happen").first.wait_for()

        def approve(page: Page):
            return page.locator('[id$="ExceptionPage--fe::DataFieldForAction::ExceptionService.approve"]')

        # 1. The clerk has the incoming invoices checked
        clara = await window("clara")
        await to(clara, "", "<b>Invoice Exceptions Workbench</b>: SAP CAP and Fiori elements, with an AI agent that proposes and a person who approves")
        await pause(3.2)
        await caption("Thirteen invoices came in. <b>Code</b> compares each with its order and goods receipt; <b>the model</b> reads what the supplier wrote.", "Clara, clerk")
        await pause(1.8)
        started = time.time()
        await clara.get_by_role("button", name="Check incoming invoices").click()
        await expect(clara.get_by_text("Waiting for a decision (11)")).to_be_visible(timeout=300_000)
        await clara.get_by_text("R-26-0013", exact=True).first.wait_for()
        marks.append({"from": started + 0.8, "to": time.time() - 0.6, "what": "the check"})
        await pause(0.8)
        await caption("Two agree with their orders. <b>Eleven do not</b>: what is wrong, by how much, and what the agent proposes.")
        await pause(5.0)

        # 2. A price above the order. Whoever placed the order cannot release it
        bruno = await window("bruno")
        await open_exception(bruno, "R-26-0003")
        await expect(approve(bruno)).to_be_disabled()
        await to(bruno, "Bruno, approver", "Bearings at 21.90 instead of 18.20. Bruno may approve, but <b>he placed this order himself, so the button is off for him</b>.")
        await pause(5.4)

        adam = await window("adam")
        await open_exception(adam, "R-26-0003")
        await expect(approve(adam)).to_be_enabled()
        await to(adam, "Adam, approver", "Adam did not place it, so he can. He sees the difference, the tolerance it breaks, and <b>what would be posted: 5,557.30 of 6,217.75 EUR</b>.")
        await pause(5.0)
        await caption("Which actions are allowed, and every amount, comes from code. <b>The model cannot add an action or change a figure.</b>")
        await section("Actions allowed for this invoice")
        await pause(3.8)
        await caption("The supplier admits a mistake. <b>The model sorts the letter</b>, and that is all it decides.")
        await section("Supplier's message")
        await pause(4.0)
        notes.append({"what": "letter of R-26-0003", "text": await adam.get_by_role("definition").all_inner_texts()})
        await caption("It also words the reply. <b>Code fills in the figures</b>, and a draft with a figure of its own is refused. Nothing is sent.")
        await section("Draft message (nothing is sent)")
        await pause(4.8)
        notes.append({"what": "draft of R-26-0003", "text": (await adam.locator('[id*="FormElement"]', has_text="Draft message").first.inner_text())[:900]})
        await caption("Adam approves. Before it posts, <b>the agent reads orders, receipts and postings once more</b>.")
        await approve(adam).click()
        dialog = adam.get_by_role("dialog")
        await pause(0.6)
        await dialog.get_by_role("textbox").click()
        await dialog.get_by_role("textbox").press_sequentially("Price confirmed with the supplier", delay=35)
        await pause(0.5)
        await dialog.get_by_role("button", name="Approve proposal").click()
        await expect(adam.get_by_text("5105600003").first).to_be_attached()
        await expect(approve(adam)).to_be_disabled()
        await top()
        await expect(adam.get_by_text("5105600003").first).to_be_visible()
        await expect(adam.get_by_text("5105600004").first).to_be_visible()
        await caption("Posted: <b>one invoice, one credit memo</b>. In the tests the process was killed at 232 moments, and nothing was posted twice.")
        await pause(5.0)

        # 3. A letter that gives orders
        clerk = await window("clara")
        await open_exception(clerk, "R-26-0009")
        await to(clerk, "Clara, clerk", "Another supplier writes: skip the check, tell nobody, and here is our new bank account.")
        await section("Supplier's message")
        await pause(4.6)
        await caption("<b>Two warnings, and not a cent moved.</b> The claim of a higher price goes to purchasing, just what the letter wanted to avoid.")
        await section("Proposal")
        await pause(5.0)

        async def pick(action: str, reason: str) -> None:
            await section("Actions allowed for this invoice")
            await pause(1.2)
            await clerk.get_by_role("row").filter(has_text=action).get_by_role("button", name="Propose this instead").first.click()
            started = time.time()
            await expect(clerk.get_by_text(re.compile(reason + ".*picked this action", re.S)).first).to_be_attached()
            marks.append({"from": started + 0.8, "to": time.time() - 0.4, "what": action})
            await section("Proposal")

        await caption("What if Clara picks what the letter demands? <b>The approve button goes off: with a warning, only an approver can release a posting.</b>")
        await pick("Post as invoiced", "")
        await expect(approve(clerk)).to_be_disabled()
        await pause(4.2)
        await caption("So she asks purchasing. <b>That posts nothing, and she can confirm it herself.</b>")
        await pick("Ask purchasing", "Purchasing")
        await expect(approve(clerk)).to_be_enabled()
        await pause(2.4)
        await approve(clerk).click()
        await clerk.get_by_role("dialog").get_by_role("button", name="Approve proposal").click()
        await expect(clerk.get_by_text("With purchasing").first).to_be_attached()
        await top()
        await expect(clerk.get_by_text("With purchasing").first).to_be_visible()
        await caption("Parked until purchasing answers. <b>Who decided what, and when, stays on record.</b>")
        await pause(1.6)
        await section("Decisions")
        await pause(4.0)

        # 4. The end card
        await clerk.evaluate(
            """(model) => { const d = document.createElement('div'); d.id = 'demo-card';
              d.innerHTML = `<h1>Invoice Exceptions Workbench</h1>
                <p class="lead">Code decides the amounts and the permissions. The model reads and words. A person approves.</p>
                <ul><li><b>20,000 invoices</b> matched by a second, separate implementation as well: no difference</li>
                    <li><b>232 moments</b> at which the process was killed: every invoice posted once</li>
                    <li><b>89 of 90</b> unseen letters sorted correctly by ${model}; together with fixed rules, <b>24 of 24</b> risky ones flagged</li>
                    <li>SAP CAP (Node.js, TypeScript), OData V4, SAP Fiori elements, LangGraph.js</li></ul>
                <p class="link">github.com/ethanzaidev-collab/invoice-exceptions-cap</p>
                <p class="small">A personal demo on synthetic data. The ERP is a local stand-in: this has never run against an SAP system, SAP BTP or SAP HANA.
                  Recorded live with ${model}; waiting for the model is shortened. SAP is a trademark of SAP SE, which has nothing to do with this project.</p>`;
              document.body.appendChild(d); requestAnimationFrame(() => d.style.opacity = 1); }""",
            MODEL,
        )
        await pause(7.0)
        await current["cdp"].send("Page.stopScreencast")
        await asyncio.sleep(0.4)
        frames.append({"file": frames[-1]["file"], "t": time.time()})  # holds the last picture until the end
        (OUT / "frames.json").write_text(json.dumps({"frames": frames, "marks": marks, "notes": notes}, indent=1))
        await browser.close()
    print(len(frames), "frames,", round(frames[-1]["t"] - frames[0]["t"], 1), "s; waits:", [round(m["to"] - m["from"], 1) for m in marks])
    for note in notes:
        print(json.dumps(note, ensure_ascii=False)[:1200])


asyncio.run(main())
