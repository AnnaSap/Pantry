# A quicker `npm run order -- browser`

The check was slow even when every chain was already signed in: chains were
opened one after another, and each tab waited for `domcontentloaded`, then up
to 15 s for `load`, then a fixed 5 s before its session was looked at — about
20 s per chain before anything was printed. And when a chain failed, the line
didn't say where to go to try it by hand.

## Design

- **No fixed waits.** A tab is ready at `domcontentloaded`. `open(p).session()`
  then asks the provider's `browser.session` every second (`settle`) until it
  answers or 10 s have passed since the tab opened (`settleMs`, `pollMs`
  options of `createBrowser`). Storage and cookie sessions (Rami Levy,
  Shufersal, Hatzi Hinam) answer on the first look; sniffed ones (SelfPoint,
  Yochananof) as soon as the site's first signed-in request goes out. Only a
  signed-out chain waits the full window before the prompt. A look that hits a
  navigation (the page redirecting while it loads) counts as "not yet".
- **Chains in parallel.** The `browser` command checks every chain at once.
  `createBrowser` launches Chrome once however many tabs ask at the same time
  (a second `launchPersistentContext` on the profile would fail on its lock)
  and keeps one tab per chain as a promise. The sign-in prompts go through one
  queue so two chains never read stdin together.
- **The site under a failure.** An error line and a "not signed in" line get
  the chain's home page (`browser.home`, else `site`) on a line of its own, so
  the terminal makes it a link.
- **Colours.** A signed-in chain is a green `✓` line, a failed or signed-out
  one a red `✗` line (every CLI error is red). Colour only on a terminal and
  not with `NO_COLOR`; the site's address stays uncoloured.
- **Tabs close by themselves.** `open(p)` also hands back `close()`, which
  closes that chain's tab. The check closes it as soon as the chain's line is
  printed, and a run closes it once the chain's cart is built, skipped or
  failed. The check no longer ends on "Enter לסגירת הדפדפן"; Chrome closes
  when the last chain is done. The only thing left to wait for is a sign-in.

- **Bot checks and blocks.** The speed-up exposed a race: the first in-page API
  call could run while the tab still showed Cloudflare's check page. Now a tab
  opening on a check ("Just a moment…", challenge markup — not merely
  Cloudflare's script, which ordinary pages carry too) gets 20 s for Chrome
  to pass it, then the household is asked to tick it in the tab. A block page
  ("Sorry, you have been blocked") fails at once: no tick gets past it.
  SelfPoint's Cloudflare does this to the automated Chrome for Victory and
  Keshet Teamim (2026-09-27) while the household's own Chrome is let in —
  that is bot detection working, and hiding the automation is the stealth the
  project declined. So a run prices a `blocked` browser chain from its guest
  mode (Victory / Keshet Teamim: the price files) with a note saying why,
  the same way a sign-in the server can't finish falls back today.

- **`--hide-automation` (opt-in, the household's call).** The household needs
  those two shops in the browser check, so `npm run order` takes
  `--hide-automation` (browser / start / run, off by default): Chrome is
  launched without `--enable-automation` and with `AutomationControlled`
  off, so it neither shows the automation bar nor sets `navigator.webdriver`.
  Nothing else is disguised and no captcha is solved. Tried 2026-09-27:
  a fresh profile with the flag got through Keshet Teamim (branch found,
  sign-in asked); the same without the flag was blocked; the old profile
  stayed blocked with the flag — Cloudflare remembers it through the site's
  cookies, so those have to be deleted in the app's Chrome.

## Tests

`settle`: answers on the first look that finds a session, gives up with null
at the deadline, looks once when already past it. The runner closes every
browser chain's tab, signed in or not, and prices a blocked chain from its
guest mode (run.test.js). `pageGate` tells a check from a block page. `HIDE_AUTOMATION` holds exactly
the two launch changes. The Chrome side itself
needs a real browser and is checked by hand.
