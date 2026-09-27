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

## Tests

`settle`: answers on the first look that finds a session, gives up with null
at the deadline, looks once when already past it. The runner closes every
browser chain's tab, signed in or not (run.test.js). The Chrome side itself
needs a real browser and is checked by hand.
