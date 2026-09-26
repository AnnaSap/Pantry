# Yochananof: pick-up branch from the environment

Yochananof is pick-up only. The branch used to be guessed from `DELIVERY_CITY`
(the first store view whose name carries the city), which in Tel Aviv always
meant יד אליהו. The household wants to choose it.

## Design

- `PROVIDER_YOCHANANOF_BRANCH`: a store code (`s79`) or a branch name
  ("סניף תל אביב – יד אליהו"; "סניף", dashes and the trailing "פיק אפ" are ignored,
  every remaining word must be a word of the branch name). `findBranch` in
  `lib/providers/yochananof.js`.
- Branches are the site's store views (`availableStores`), the only places an
  online order can be collected. Set but not found → the city rule applies and the run's
  note says the named branch is not a pick-up point, so the order is never
  silently moved to another branch.
- Unset → unchanged behaviour.

## Finding (2026-09-27)

The chain lists ~45 stores (`externalStores`) but only 24 pick-up views.
"תל אביב – נחלת יצחק" (store 35, נחלת יצחק 20) is a shop without pick-up; the
nearest pick-up branch is `s79` תל אביב יד אליהו (יגאל אלון 57).
