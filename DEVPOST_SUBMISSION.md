# ClinNote Devpost submission text

Verified facts for the seven Devpost prompts, ready to paste and edit. Every number below was recomputed from the repository on 3 December 2026 with `npm test` and `npm run eval:json`. Each blockquote is a note for the author and is not meant to be pasted.

> The sentences in the first person are yours to write. The facts under each prompt are checked, and the note in each blockquote says what only you can add.

## Inspiration

- A hospital discharge note is written for the next clinician, not for the family going home. Shorthand such as `PO BID q12h PRN`, `eGFR` and `SpO2` is routine on the ward and opaque at the kitchen table.
- ClinNote's own four preset notes hold 13 to 17 pieces of shorthand each. On the default pediatric asthma note a reader meets 15 of them in a few lines.
- A second problem sits under the first. A plain-language summary is only safe if every dose, date, route and allergy in it can be traced back to the note it came from. A summary that quietly turns 75 mcg into 75 mg is easier to read and wrong by a factor of 1000.

> Say in your own words why discharge paperwork matters to you, and who you watched struggle with it. Keep names, schools and places out of it.

## What it does

- ClinNote rewrites a discharge note from shorthand into plain English or Spanish. Every explained term is a numbered highlight tied to the exact characters it came from in the source, and hovering a highlight lights up its row in the glossary table.
- A claim check verifies each dose, lab value, date, route, frequency and allergy in the plain-language text against the source note. On the knee replacement preset it verifies 17 claims and flags none.
- A hazard engine audits any pasted draft against the source and sorts what it finds into five bands. The bands are Critical, Omission, Negation flip, Unsupported and Grounded.
- **Planted Error Draft** is a one-click demo of that engine. It loads one of three example drafts, each a preset's own plain text with one planted error. One click turns the scorecard to Critical Review with a single hazard row, and clicking that row selects the exact characters in the source that prove the error.
- The three planted errors are a 1000x dose flip (the source orders Levothyroxine 75 mcg and the draft writes 75 mg), a dropped negation (the source says "No dyspnea at rest" and the draft says the patient has it) and ibuprofen added beside a blood thinner that the source says to avoid.
- A 24-hour dose clock lays the day's doses out by hour and checks four common over-the-counter add-ons for collisions.
- A red-flag checklist gives a fixed next step for symptoms at home.
- A signed audit exports the check as JSON, CSV or Markdown with a SHA-256 digest, so a later edit to the report is detectable. The digest is an integrity check, not a signature.
- Case links let two people open the same case. The default link omits any pasted text. A separate link can carry it, and the page warns that this text can be read by anyone who has the link.
- Everything runs in the browser tab. The page's Content-Security-Policy sets `connect-src 'none'`, so it cannot send pasted text anywhere.

> Add one or two sentences on the moment you decided a safety check mattered more than nicer wording.

## How we built it

- Plain HTML, CSS and browser ES modules with no dependencies, no build step and no framework. Node runs the tests.
- The lexicon holds 145 terms, each with a plain meaning in English and Spanish.
- Term detection respects context. A scope step marks each term as negated, uncertain, historical or family history, so "No dyspnea" and "mother with asthma" are not read as the patient's current condition.
- The hazard engine is deterministic string analysis against the source note. It compares units and magnitudes, frequencies, routes, laterality, allergies and vital signs, and it never invents evidence. A row with no source characters behind it says so.
- The SHA-256 implementation is bundled in pure JavaScript and checked against the FIPS 180-4 known-answer vectors, including the one-million-letter block.
- The page ships 21 in-page self-tests that run the same engine the page uses.
- The test suite has 554 tests and all 554 pass. They cover the engine, the hazard engine, signed exports, bookmarks, the page controller under a simulated DOM, and a repository hygiene scan.

> Name the tools you used to write the code and the terms on which you used them. See the disclosure at the end of this file.

## Challenges we ran into

- Negation scope. A cue such as "no" applies to some of the words after it and not others, and the engine has to decide where its reach ends. One documented limit is that negation cues reach a fixed window of ten tokens.
- Family history. A medicine mentioned for a relative must not back an order for the patient. The claim check keeps those apart.
- A held-out set that stopped being hard. The 12 held-out notes were labeled before the lexicon grew to 145 terms. The engine now finds every labeled term in that set, so the set no longer tests what happens when a term is missing from the lexicon.
- Readability that does not move. The plain-language output is still long, because clinical sentences carry many facts. On the four English presets the Flesch-Kincaid grade falls from an average of 13.77 to 11.84.

> Pick one of these and describe the bug you remember best, including how you found it.

## Accomplishments that we're proud of

| Check | Result | How it was measured |
| --- | --- | --- |
| Held-out term detection | 69 of 69 labeled terms found, 0 false alarms | 12 notes labeled on 18 November 2026 under a frozen rule |
| Capitals-rule baseline on the same set | 39 of 69 terms found | same 12 notes |
| Planted claim errors caught | 20 of 20 flags across 19 cases, 0 false flags | development corpus, re-run on every page load |
| Context scope | 11 of 11 cases exact | labeled scope cases |
| Negation flagging | F1 1.0000 on 26 labeled notes | development corpus |
| In-page self-tests | 21 of 21 pass | the page's own self-test drawer |
| Unit tests | 554 of 554 pass | `npm test` on 3 December 2026 |
| Planted Error Draft | 3 of 3 cases show exactly one hazard, and the preset's own text shows none | `tests/planted-error.test.js` |

Every note and label in these sets was written by one author. The development corpus was written alongside the engine, so its scores are an upper bound.

> State what you are proud of in one sentence.

## What we learned

- A perfect score on a small set is a warning, not a victory. The held-out set was written to be hard, the lexicon then grew to cover it, and the score stopped telling us anything about missing terms.
- A readability formula measures sentence and word length. It does not measure understanding, and the English Flesch-Kincaid grade is not valid for Spanish text.
- A safety catch is easier to trust when the user can see the characters it rests on. The jump from a hazard row to the exact source span does more for trust than a larger score.

> Add the lesson that changed how you work.

## What's next for ClinNote

- A fresh held-out set, written after the lexicon froze, so that coverage gaps are tested again.
- A review of the term labels and the hazard rules by a clinician or pharmacist.
- True Spanish translation. Custom Spanish output is word substitution today, and the four presets use curated Spanish text.
- A comprehension check with real readers, which has not been run.

## Built with

HTML, CSS, JavaScript ES modules, the Node.js built-in test runner, and a SHA-256 implementation written in plain JavaScript. No frameworks and no third-party packages.

## Try it

- Live demo at https://aariv.xyz/clinnote/
- Source at https://github.com/draarivpatel-ui/clinnote

## A 60-second walkthrough

1. 0 to 5 seconds. Show the default note and the line of shorthand terms, 15 down to 2.
2. 5 to 15 seconds. Hover a numbered highlight and watch its row light up in the glossary table.
3. 15 to 30 seconds. Choose **Planted Error Draft**. The scorecard turns to Critical Review with one row, Dose unit mismatch.
4. 30 to 40 seconds. Click the row. The source selects "Levothyroxine 75 mcg" while the draft wrote 75 mg.
5. 40 to 50 seconds. Choose the other two example drafts, a dropped negation and ibuprofen beside a blood thinner.
6. 50 to 60 seconds. Switch to Spanish and show that the same checks and labels follow.

## Limits, in plain words

- Every number comes from synthetic notes written by one author. No real patient records were used.
- A missed term stays unexplained. The lexicon has 145 entries and terms outside it are not caught.
- The claim check confirms that a value appears beside its subject in the source. It cannot tell whether the advice itself is right, and claims it cannot extract pass through unchecked.
- The add-on check covers four over-the-counter items. An unlisted supplement shows no collision, which is not the same as safe.
- The dose clock has eight fixed slots, so real prescribed times can be rounded.
- ClinNote does not diagnose, prescribe or replace a clinician, pharmacist or interpreter. A clinician still has the final word.

## Note on automated tools

The Planted Error Draft control, its three example drafts, the tests that cover them and this file were written on 3 December 2026 with the help of an automated coding assistant, a large language model agent running in the author's editor. Each behavior claim was then checked by running the test suite and a real headless browser at 1440 by 900 and 390 by 844. Mistakes in the assistant's drafts were found and fixed before the commit.

> Complete this note for the earlier work. Say which tools, if any, helped build the first 20 commits, and keep to what you can show.

## Note on the event

The ClinNote repository's first commit is dated 22 October 2026, and the project existed before this event. The Planted Error Draft control, its tests and this submission text were added on 3 December 2026.

> Name the event and give its dates, and confirm that this work falls inside its window.
