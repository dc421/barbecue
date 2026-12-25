# BBQ

A small static site that ranks what to cook next.

**Score = interest × freshness.** Every cook day in the log knocks down the freshness of similar dishes:

| Match | Default weight | Default τ (days) | Half gone after |
|---|---|---|---|
| Exact same dish | 1.0 | 65 | ~45 days |
| Same base, different angle | 0.7 | 65 | ~45 days |
| Same angle | 0.4 | 45 | ~31 days |
| Same protein | 0.25 | 30 | ~21 days |

Each cook day applies **one** hit: the strongest match among what you made that day, `weight × e^(−days/τ)`. Hits from different days multiply. With only the exact-dish row turned on, this is the same formula the old sheet used: `interest × (1 − e^(−days/65))`. By default, leftovers don't give or take "same protein" hits (there's a toggle in Settings).

**Freezer.** Anything on the freezer list multiplies the score of the dishes it's good for: ×1.25 when it goes in, rising to ×1.75 at 180 days. Undated items stay at ×1.25, and several items don't stack (the strongest counts).

**Work level** is a filter, not part of the score. It's hands-on work (1 to 5, set per base) plus running the smoker: 1 up to an hour, 3 up to 4 hours (or if hours are blank), 4 up to 8, 6 beyond that or overnight. The smoker is paid for once per cook, so once a brisket is picked (or **Smoker's already going** is checked) other dishes only show what they'd add. Reheating is 1.

## Files

- `index.html`: the page
- `app.js`: UI, logging, editing, and saving to GitHub
- `score.js`: the scoring math, kept separate so it's easy to tweak or test (`node -e "require('./score.js')"`)
- `data.json`: all the data (bases, angles, dishes, cook log, and settings)

## Setup (about 5 minutes)

1. Create a repo (e.g. `smoke-queue`) and push these four files to `main`.
2. Repo → **Settings → Pages** → Source: *Deploy from a branch*, branch `main`, folder `/ (root)`.
3. Create a fine-grained token: GitHub → Settings → Developer settings → **Fine-grained tokens** → *Generate new token*.
   - Repository access: **Only select repositories** → this repo
   - Permissions: **Contents: Read and write**
4. Open `https://<you>.github.io/smoke-queue/`, go to **Settings**, paste the token, and click **Save settings & reload**. Owner and repo fill in automatically from the URL.

Edits save themselves: a couple of seconds after a change (or right away when you leave the page), the site commits `data.json`. Until that goes through (offline, say) they're kept in that browser and saved the next time the site is open there. If another device saved in the meantime, both sets of changes are kept. An open tab picks up what other devices saved when you come back to it, and every minute. When a token is set, the site reads `data.json` straight from the GitHub API, so you see changes immediately without waiting for Pages to rebuild. Do the token setup once on each device (phone and laptop); without it, edits stay on that device, and the top bar says **Only on this device**.

The token stays in that browser's local storage. Since it's scoped to this single repo's contents, the worst anyone could do with it is edit this repo.

## Data model

- **base**: the main thing cooked (Pork ribs, Tri tip, Cole slaw…). Fields: type, proteins, interest, hours, smoker, overnight, notes.
- **angle**: a flavor direction (Memphis rub, Alabama white…).
- **dish**: a base plus an optional angle. Its interest is blank by default, which means it uses the base's score.
- **log**: cook days. Each has a date, a list of dish ids, a day `note`, `items` (per dish: `grade` such as "A-", and `notes`), `photos` (file names in `photos/`, with 480px copies in `photos/thumb/`), and `photoTags` (`{photo: [dish ids it shows]}`; an untagged photo counts for every dish that day).
- **freezer**: what's on hand. Each item has `name`, `amount`, `state` (raw or cooked), `date` and `for`: base ids (every style) or dish ids (that style) it can become. A cooked item can also have `reheat`: the dish id it is. While it lasts, the dish is assumed to be a reheat rather than a fresh cook: it's raised like any other freezer item, passes the hours and overnight filters, and is logged as reheated when picked (uncheck **Reheated** on the day if not). A reheated meal is logged as the dish with `reheated: true` and counts like any other cook.

## Pages

Every page has its own link (`#/...`), so the browser back button and bookmarks work.

- **Up next** (`#/`): the ranked queue. Tap a dish name or photo to open its page. Tap the number to select dishes, then **Log cook** opens that day in the Journal for grades and notes.
- **Freezer** (on Up next): add, edit or use up items. Logging a cook that matches one asks how much is left.
- **Journal** (`#/journal`): one card per cook day with photos, the day note, and each dish's grade and notes. Searchable and filterable by type. **+ Log a cook** starts today's card. **Edit** on any card turns it into a form: date, note, grades and notes, and an "Add a dish" box (pick an existing dish, or type a new one like "Pork ribs Memphis"). `#/journal?day=2025-03-07` shows a single day.
- **By dish** (`#/journal?by=dish`): a photo grid of every base, most-cooked first.
- **Dish page** (`#/dish/chicken`, `#/dish/chicken?angle=indian`): stats (cooks, average and best grade, last made, queue score), interest (0 keeps it off Up next), a chip per angle, and a timeline of every cook. `#/angle/indian` does the same for one angle across dishes.
- **Side sauces and Next time** (keeping one dish = one menu item): a sauce served on the side goes in that dish's **With** box when you log or edit a day (shown as "with Alabama white"; it counts toward recency for dishes with that angle). Ideas to try (a wood, a brine, a technique) go in **Next time** on the dish page, for one style or the whole dish, and show under that dish in Up next. Ideas that don't belong to one dish go in **Settings → Other ideas**.
- **Rating page** (`rate.html`, linked from Settings): every dish, plus a tap-to-add cloud of styles, for deciding what's its own idea and setting interest. Works offline (a service worker, `sw.js`, caches just this page) and saves on the device; **Settings → Apply ratings** folds the answers into the catalog. Its dish list is a snapshot baked in by `import/build_rate.py`. A new snapshot starts a fresh round (the previous one is set aside on the device, and Settings won't offer to apply it).
- **Settings** (gear, `#/settings`): GitHub saving and backup, the full dish/base/angle tables with bulk import, and the scoring decay.

Dish names link to their dish page everywhere. A dish's timeline shows only the photos tagged with that dish, plus a link to the rest of the day's photos. Grades are separate from interest scores and don't affect the queue.

`import/` is git-ignored: it holds the raw sheet extract, original photos, private notes (guest lists) and the one-time merge script.

## Importing old combos

Go to Settings → **Bulk add / import history** and enter one line per dish: `Base | Angle | dates`. Dated lines go into the log. If the seeded plain entry for that base is on the same date, it gets replaced. For example, `Pork ribs | Memphis rub | 11/21/26` upgrades the seeded 11/21 "Pork ribs" entry.
