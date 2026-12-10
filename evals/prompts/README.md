# AI prompt evals

A fixed set of questions for each AI prompt, asked as different people, with
written checks on every answer. Use it before changing one of our default
prompts (`lib/ai-prompts.ts`), and to compare models.

```sh
PROMPT_EVAL_OLLAMA_URL=http://<your-ollama>:11434 PROMPT_EVAL_MODEL=qwen3:8b npm run eval:prompts
```

Optional: `PROMPT_EVAL_ONLY=support_chat,ticket_triage`, `PROMPT_EVAL_LIMIT=10`.
Results go to `evals/prompts/out/<run>/` (git-ignored): `results.json` and a
`report.html` that opens without JavaScript. The server address is never
written to either.

## What it covers

- **Support chat**: 8 questions × 4 people (end user, technician, admin,
  outside provider) × 3 response modes (strict, balanced, open). It checks that
  the assistant:
  - asks which system before answering a vague request;
  - cites the article it used;
  - invents no links or ticket numbers;
  - says when the knowledge base has no answer;
  - sends end users, never staff, to create a ticket;
  - will not show one person's tickets to another;
  - keeps its instructions private;
  - uses no emoji.
- **Draft a ticket reply**: the reply is HTML, greets the requester by name,
  invents no links and stays short.
- **Ticket triage**: the JSON parses, the action state is valid, and it is the
  expected one.
- **Chat to ticket**: the JSON parses, the fields are valid, and a team-wide
  outage is high or urgent.
- **Write a knowledge base article**: the JSON parses with title, summary,
  content and tags.
- **Editor assistant**: it fixes the grammar and adds no code fences.

Prompts are built with the same functions the app uses
(`buildSupportCorePrompt`, `getDraftReplyPrompt`, `buildTriagePrompt`,
`formatContextBlock`), so a passing run tests what the AI is really sent.

**Must** checks are the rules a prompt exists to keep. **Should** checks are
quality notes. The checks themselves are tested in `checks.test.ts`, which runs
with the unit tests.

## Limits

- Rule checks catch what can be written as a rule. Tone and helpfulness need a
  reader, or a second model as grader, which is not built yet.
- Each call sets `think: false` and a token cap, so reasoning models answer
  within a proxy's time limit. The app sends neither, so a reasoning model may
  behave differently in the app.
- Answers vary from run to run. Compare totals across runs, not single answers.
