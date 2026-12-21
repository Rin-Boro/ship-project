# ship-project

Where every task is right now, what can go to production, and which tasks have been stuck for too long.

[Русская версия](README.ru.md)

> Early days. The core is in: it works out the board, the release plan, stuck tasks and messages from facts. Reading those facts from git, GitHub and deploys comes next.
>
> Try it on the example: `npx ship-project board --facts examples/demo.json --since 2026-12-06`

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

## How it will run

One core that turns facts into a board, and several ways to run it:

1. CLI and MCP, locally, no server.
2. A GitHub Action: moves cards, posts to Telegram, sends a weekly digest of slow tasks. No server either.
3. Self-hosted (docker or your own Supabase) for buttons in Telegram, instant events and a page with task chains.

What's on staging and production is read from GitHub Deployments (Vercel, Netlify and others create them already), environment branches, tags, or a `/version` URL that returns the commit.

## License

MIT
