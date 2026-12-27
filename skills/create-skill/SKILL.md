---
name: create-skill
description: Use when the user asks to create, change or improve a skill, or to save a way of doing a task so that it can be reused later.
---

# Create a skill

A skill is a folder that holds a `SKILL.md` file. Its name and description are listed in every chat, and the rest of the file is read only when a task matches.

## Before you write

Find out what you do not already know from the conversation:

- What task the skill covers, and what a good result looks like.
- What someone would say or ask when the skill should be used.
- Where it should apply: in this folder only, or in every chat.

## Write the file

```markdown
---
name: weekly-report
description: Use when the user asks for a weekly status report.
---

# Weekly report

1. First step.
2. Second step.
```

- `name`: lowercase letters, digits and single dashes, at most 64 characters. It must be the same as the folder name.
- `description`: one line, at most 1,024 characters. Say when to use the skill, in the words a user would use. This is the only part read before the skill is chosen.
- Body: the steps, rules and examples that are not obvious. Leave out general advice. Keep it under 250 lines, and put long reference material in other files of the folder, named in `SKILL.md`.
- Scripts are optional. Add one only when steps must run exactly the same way each time. Run it with its interpreter (`sh tools/scripts/check.sh`), and do not assume that Python or Node is installed.

Never put passwords, keys or tokens in a skill.

## Where to save it

- **This folder only:** write it to `.pengy/skills/<name>/SKILL.md` with the write_file tool. It is available from the next message.
- **Every chat:** you cannot write to the user's own skills. Write it to `skill-drafts/<name>/SKILL.md`, then ask the user to add it with Import folder on the Skills tab of the Plugins page.

Folders under `/skills/` are read-only. To change a skill from there, copy it to one of the two places above under the same name, and edit the copy. The copy is used instead of the original.

## Finish

Tell the user the path, what the skill does, and when it will be used.
