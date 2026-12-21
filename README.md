# ship-project

Where every task is right now, what can go to production, and which tasks have been stuck for too long.

[Русская версия](README.ru.md)

> Early days. It already reads git and GitHub, prints the board and moves cards on GitHub Projects and posts to Telegram; the Action comes next.

```sh
npx ship-project                 # in a repo folder
npx ship-project ../api ../web   # several repos of one product
npx ship-project --lang ru --since 2026-12-20   # and the messages it would send
```

## The idea

Most board columns aren't opinions, they're facts about the code. A task is "merged but not on staging" when its commit is in `main` and the staging deploy doesn't include it yet. Nobody should have to drag that card by hand, and nobody should have to remember to.

ship-project reads git, pull requests and deploys, works out where each task is and moves it on your GitHub Projects board. People only say what a machine can't know: "I checked it", "tester approved", "sent back, here's why".

The default board:

1. In progress
2. Merged to main, not on staging
3. On staging, developer is checking
4. On staging, tester is checking
5. Ready for release
6. In production
7. Done

Columns are configurable. Solo projects get a shorter board without the testing steps.

## What it tells you

In a Telegram group, each message goes to its own topic (production, staging, tests) and mentions the person it's for:

- "Your task came back with a note"
- "Your task is ready for production"
- to the tester: "Fix #3 for task 2 is on staging now"
- "Task 45 is ready, but task 73 is only in main, and production can't go without it"

And the questions nobody answers well today:

- **Up to which commit can production go?** Production gets a commit, not a task, so everything merged before it goes too. "You can ship up to a1b2c3: tasks 12, 45 and 51 are checked. Task 73 comes next and isn't, task 80 is waiting on it."
- **What's been stuck for too long?** How many days each task spent in each column, how many times it came back, and what is waiting behind it.

## For whom

- **Solo developers:** what's merged but not deployed, what's forgotten on staging, what goes out with the next deploy.
- **Teams:** the whole board, Telegram topics, buttons, returns with notes, release checks.
- **Vibe coders and AI agents:** what's live right now in plain words, the last version that worked, and an MCP server so the agent can ask "which of my tasks came back with notes" and fix them.

## Where the facts come from

**git**, no token needed:

- the first-parent history of `main`;
- what's deployed: a branch named after the environment (`staging`, `production`, `prod`…), or tags left by deploys (`deploy/stage/20261221-0621`, `prod/…`, `v1.4.0` for production). A release branch deployed before it was merged back counts from the moment it landed in `main`;
- pull requests from merge messages, with their branch names.

**GitHub**, if `GITHUB_TOKEN` is set or you're logged in with `gh`:

- pull requests into `main` and the issues they close;
- issues: assignee, "blocked by" links, or "Depends on #73" in the description;
- deployments (Vercel, Netlify and others create them). Previews are skipped;
- comments that say what a machine can't know:

| Comment                                           | Means                               |
| ------------------------------------------------- | ----------------------------------- |
| `/checked` or `/проверил`                         | the developer checked it on staging |
| `/ok` or `/принято`                               | the tester approved it              |
| `/return the button does nothing` or `/вернуть …` | sent back, with a note              |

Task numbers come from PR titles, branch names (`feature/45-login`), commit messages and "closes #45". A PR that names no task is a task itself.

## The board on GitHub Projects

```sh
npx ship-project init          # creates a board for the repo and saves it to ship-project.json
npx ship-project sync --dry    # what would move
npx ship-project sync          # move the cards
```

Or point it at a board you already have: `"project": "https://github.com/orgs/acme/projects/3"`. The columns are added as options of the `Status` field. Options you already have stay, and so does every card ship-project knows nothing about, like a backlog. Finished tasks older than two weeks aren't added.

New boards come with GitHub's own workflows ("Item closed" → Done, "Pull request merged" → Done). They'll fight ship-project, which puts the card back on the next sync. Turn them off under the board's ⋯ → Workflows.

The token needs the `project` scope: `gh auth refresh -s project`.

## Messages in Telegram

1. Make a bot with [@BotFather](https://t.me/BotFather) and put its token in `TELEGRAM_BOT_TOKEN`.
2. Add the bot to your group as an admin that may manage topics, and write anything there.
3. Run:

```sh
npx ship-project telegram      # finds the group, creates the topics Production, Staging, Tests
npx ship-project notify --dry  # what it would say
npx ship-project notify        # say it
```

`telegram` writes the group, the topics and everyone it found on the board into `ship-project.json`. Fill in their Telegram names:

```json
"telegram": {
  "chat": -1001234567890,
  "topics": { "production": 2, "staging": 3, "tests": 4 },
  "people": { "octocat": "@octo", "ann": 123456789 },
  "tester": ["@qa_kate"]
}
```

A name gets an @ mention, a number gets a link that pings that user. Someone missing from `people` is written by their GitHub login without an @, so a stranger with the same nickname isn't pinged.

`notify` sends what happened since its last run, one message per topic, and remembers what it sent in `.ship-project/sent.json` (add `.ship-project/` to `.gitignore`). The first run sends nothing, it only remembers where things stand, so a new bot doesn't post a month of history. `--since 2026-12-01` sends older events anyway. Run it by cron or after each deploy; the Action will do that for you.

## Settings

`ship-project.json` in the repo, all optional:

```json
{
  "preset": "team",
  "environments": { "Production – web": "production" },
  "branches": { "staging": "develop" },
  "tags": { "production": "release-*" },
  "taskRepo": "acme/tasks",
  "repos": ["../api"]
}
```

Presets: `team` (developer and tester sign off on staging), `solo` (what's on staging can ship), `vibe` (main goes straight to production).

## How it will run

One core that turns facts into a board, and several ways to run it:

1. CLI and MCP, locally, no server.
2. A GitHub Action: moves cards, posts to Telegram, sends a weekly digest of slow tasks. No server either.
3. Self-hosted (docker or your own Supabase) for buttons in Telegram, instant events and a page with task chains.

What's on staging and production is read from GitHub Deployments (Vercel, Netlify and others create them already), environment branches, tags, or a `/version` URL that returns the commit.

## License

MIT
