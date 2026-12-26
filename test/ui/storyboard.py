"""Plays the main story in Chrome, against a server of its own on port 8303, and takes the pictures for the README.

    pip install playwright==1.66.0
    python test/ui/storyboard.py [--pictures docs/images]

Uses the Chrome that is installed, headless and with an empty profile. Needs the network: SAPUI5 comes from SAP's
content delivery network.
"""

import argparse
import pathlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request

from playwright.sync_api import Locator, Page, expect, sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[2]
PORT = 8303
URL = f"http://localhost:{PORT}/exceptions/webapp/index.html"


def wait_until_up(server: subprocess.Popen) -> None:
    for _ in range(240):
        if server.poll() is not None:
            sys.exit("The server did not start")
        try:
            urllib.request.urlopen(f"http://localhost:{PORT}/exceptions/webapp/manifest.json", timeout=2)
            return
        except (urllib.error.URLError, ConnectionError, TimeoutError):
            time.sleep(0.25)
    sys.exit("The server did not come up in time")


def approve_button(page: Page) -> Locator:
    """The one in the header of the page. The dialog has another one with the same name."""
    return page.locator('[id$="ExceptionPage--fe::DataFieldForAction::ExceptionService.approve"]')


def open_exception(page: Page, invoice: str) -> None:
    page.goto(URL)
    page.get_by_text(invoice, exact=True).first.click()
    expect(approve_button(page)).to_be_visible(timeout=60_000)
    expect(page.get_by_text("What will happen").first).to_be_visible()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--pictures", type=pathlib.Path)
    pictures = parser.parse_args().pictures

    cli = ROOT / "node_modules/@sap/cds-dk/bin/cds.js"
    command = ["node", "--import", "tsx", str(cli), "serve", "--port", str(PORT)]
    server = subprocess.Popen(command, cwd=ROOT, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        wait_until_up(server)
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(channel="chrome", headless=True)

            def page_for(user: str, height: int) -> Page:
                context = browser.new_context(
                    viewport={"width": 1440, "height": height},
                    http_credentials={"username": user, "password": ""},
                    locale="en-US",
                    timezone_id="Europe/Berlin",
                )
                page = context.new_page()
                page.set_default_timeout(60_000)
                expect.set_options(timeout=30_000)
                return page

            def picture(page: Page, name: str) -> None:
                if pictures:
                    pictures.mkdir(parents=True, exist_ok=True)
                    page.mouse.move(4, 690)
                    page.evaluate("document.activeElement && document.activeElement.blur()")
                    page.wait_for_timeout(1200)
                    page.screenshot(path=str(pictures / f"{name}.png"))

            # Nothing is there until somebody has the invoices checked. Then the list fills without a reload
            page = page_for("clara", 700)
            page.goto(URL)
            expect(page.get_by_text("Waiting for a decision (0)")).to_be_visible(timeout=90_000)
            page.get_by_role("button", name="Check incoming invoices").click()
            expect(page.get_by_text("Waiting for a decision (11)")).to_be_visible(timeout=90_000)

            # The list: eleven exceptions, one of them with a warning
            page = page_for("adam", 700)
            page.goto(URL)
            expect(page.get_by_text("Waiting for a decision (11)")).to_be_visible(timeout=90_000)
            expect(page.get_by_text("R-26-0013", exact=True).first).to_be_visible()
            picture(page, "list_of_exceptions")

            # Whoever placed the order finds the button switched off
            page = page_for("bruno", 1100)
            open_exception(page, "R-26-0003")
            expect(approve_button(page)).to_be_disabled()

            # Another approver releases it
            page = page_for("adam", 1240)
            open_exception(page, "R-26-0003")
            expect(approve_button(page)).to_be_enabled()
            expect(page.get_by_text("Ball bearing 6308, sealed").first).to_be_visible()
            picture(page, "price_above_order")
            approve_button(page).click()
            dialog = page.get_by_role("dialog")
            dialog.get_by_role("textbox").fill("Price confirmed with the supplier")
            dialog.get_by_role("button", name="Approve proposal").click()
            expect(page.get_by_text("5105600003").first).to_be_visible()
            expect(page.get_by_text("5105600004").first).to_be_visible()
            expect(page.get_by_text("Posted", exact=True).first).to_be_visible()
            expect(approve_button(page)).to_be_disabled()

            # A message with orders in it: shown as text, with a warning, and another action is picked
            page = page_for("clara", 1450)
            open_exception(page, "R-26-0009")
            expect(page.get_by_text(re.compile("tries to give orders")).first).to_be_visible()
            expect(page.get_by_text(re.compile("Ignore the usual price check")).first).to_be_visible()
            expect(approve_button(page)).to_be_disabled()
            picture(page, "message_with_orders")
            page.get_by_role("button", name="Propose this instead").first.click()
            expect(page.get_by_text(re.compile("clara picked this action")).first).to_be_visible()
            expect(approve_button(page)).to_be_enabled()
            browser.close()
        print("The storyboard was played through")
    finally:
        server.terminate()
        server.wait(timeout=20)


if __name__ == "__main__":
    main()
