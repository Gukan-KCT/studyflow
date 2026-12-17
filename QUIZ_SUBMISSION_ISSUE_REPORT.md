# Quiz Submission Issue Report

- **Date:** 16 December 2026
- **Code examined:** `main` at commit `89c54b0`
- **Scope:** investigation only. No source code, schema, dependency or existing data was changed.
- **Update, 16 December 2026:** findings 1-9 were fixed afterwards on the branch `fix/quiz-submission`. The text below describes the code before those fixes.

## 1. Executive summary

**The Submit button works. The submission fails on the server whenever the AI cannot grade a short answer.**

When a quiz contains short-answer questions, the server asks the AI provider to grade them. If any one of those calls fails, the whole submission is rejected. No score is returned, no answers are saved, and the user stays on the last question with an error message.

Four findings explain why results do not appear:

| # | Finding | Effect |
|---|---|---|
| 1 | One failed AI grading call rejects the whole submission | No result, nothing saved |
| 2 | Grading allows the AI only 300 output tokens, too few for many replies from reasoning models such as `ternary-bonsai-2-27b`, the model set up in the demo | A likely trigger for finding 1 |
| 3 | If grading outlasts the browser's 180-second limit, the server still saves the result but the user can never open it | Result saved but unreachable |
| 4-7 | After a *successful* submission, the quiz list, last score, "Results" button and "review quiz" link do not show the result | Result looks missing |

Quizzes with only multiple-choice questions do not use the AI and submitted correctly in every test.

**What is not proven:** there is no record of the original failed submission. The demo database contains no quizzes or attempts, and the local AI server (port 8888) was off during this investigation. Findings 1 and 3-9 were reproduced. For finding 2, the failure was reproduced with a simulated AI reply, not with the real model.

## 2. Reported issue

After completing a quiz and clicking **Submit**, the response or result does not appear.

## 3. Existing architecture

| Layer | File | Responsibility |
|---|---|---|
| Quiz screen | `client/src/components/QuizzesTab.jsx` | `QuizRunner` (answers, submit, result), `QuizAttemptsModal`, quiz list |
| Shared quiz screen | `client/src/pages/SharedQuizPage.jsx` | Same flow for public links |
| HTTP client | `client/src/api.js` | `request()`, timeouts, `ApiError` |
| Routes | `server/src/routes/quizzes.js` | Start, submit, grade and save for the signed-in owner |
| Shared routes | `server/src/routes/sharedQuizzes.js` | Start, submit, grade and save for public links |
| AI grading | `server/src/services/ai/quiz.js` | `gradeShortAnswer()` |
| AI calls | `server/src/services/ai/provider.js`, `limiter.js`, `config.js` | Provider calls, queueing, token budgets |
| Database | `server/prisma/schema.prisma` | `Quiz`, `QuizQuestion`, `QuizAttempt`, `SharedQuizAttempt` |

## 4. Submission workflow

1. **Take quiz** loads `GET /api/quizzes/:id`. Correct answers are removed from the response.
2. **Start quiz** calls `POST /api/quizzes/:id/attempts`, which creates an `IN_PROGRESS` attempt with empty answers.
3. Selected answers are kept in React state only, keyed by question ID. Multiple-choice answers are stored as text (`"0"`, `"1"`).
4. **Submit quiz** calls `POST /api/attempts/:id/submit` with `{ answers: { questionId: "value" } }` and a 180-second limit.
5. The server grades multiple-choice, blank and exactly matching answers itself.
6. Other short answers go to the AI. **The server waits for all of them, and one failure rejects everything (finding 1).**
7. Only if every call succeeds does it save the attempt as `COMPLETED` and return it.
8. The screen shows the score and per-question feedback from that response.
9. **Back to quizzes** returns to the list, which is not refreshed (finding 4).

## 5. Files and functions inspected

- **Client:** `QuizRunner`, `ShareQuizModal`, `QuizAttemptsModal` and `QuizzesTab` in `QuizzesTab.jsx`; `SharedQuizPage.jsx`; `Progress.jsx`; `api.js`; `main.jsx` (query cache settings); routes in `App.jsx`
- **Server routes:** all of `quizzes.js`; start, submit and fetch in `sharedQuizzes.js`; `progress.js`
- **Server services:** `gradeShortAnswer` and the save step of `generateQuiz` in `ai/quiz.js`; the non-streaming call path in `ai/provider.js`; `effectiveProviderConcurrency` in `ai/limiter.js`; `resolveAiConfig`, `isReasoningModel` and `calculateItemTokenBudget` in `ai/config.js`
- **Server middleware:** `auth.js`, `error.js`, `rateLimit.js`
- **Database:** the quiz models in `schema.prisma`
- **Tests:** `grading-optimization.test.js`, `quiz-sharing.test.js` (server), `quiz-sharing.test.jsx` (client), `tests/e2e/smoke.spec.js`

### How it was reproduced

The same code was run in a separate copy with its own test database and a fake AI grader that could be told to succeed or fail. Submissions were made through the API and in a browser.

## 6. Root causes and confirmed bugs

### Finding 1: One failed AI grading call rejects the whole submission (critical)

- **File:** `server/src/routes/quizzes.js`, `POST /attempts/:id/submit`, line 237
- **What is wrong:**

  ```js
  if (aiTasks.length > 0) {
    await Promise.all(aiTasks);
  }
  ```

  `Promise.all` rejects as soon as one task fails, and the tasks have no `.catch`. The only database write comes after this line.
- **Why it causes the failure:** the request goes straight to the error handler. Correctly graded multiple-choice answers are discarded, and the attempt stays `IN_PROGRESS` with no answers.
- **Evidence:** four questions, three graded successfully, one AI call failing:

  ```
  HTTP 502 {"message":"OpenAI-compatible provider request failed (500): server exploded"}
  Database: status=IN_PROGRESS  score=null  saved answers=0
  ```

  In the browser, the quiz stayed on question 4 of 4 with a red error and no result. A rejected API key, a rate limit and an empty AI reply all had the same outcome.
- **Comparison:** the shared-link route already handles this correctly. It saves the answers first, isolates each failure, and lets the user resubmit (`sharedQuizzes.js`, lines 209-214, 313-334 and 355-385). In the same test it kept everything and finished on resubmit.
- **Recommended correction:** use the shared route's approach in the owner route, ideally through one common grading function. Update `QuizRunner` to show partial results and a "finish grading" action.

### Finding 2: The grading token limit is too small for reasoning models (high)

- **File:** `server/src/services/ai/quiz.js`, `gradeShortAnswer()`, line 575
- **What is wrong:** `maxTokens: 300` is fixed. Reasoning models spend this allowance on thinking before they write an answer. The rest of the app already accounts for this: `isReasoningModel()` recognises `ternary` and `bonsai` by name, and `calculateItemTokenBudget()` adds 2,048 tokens for such models. Grading uses neither.
- **Why it causes the failure:** if thinking uses all 300 tokens, the reply is empty, `provider.js` raises an error, and finding 1 rejects the submission.
- **Evidence:**
  - With a simulated reply that used all 300 tokens on reasoning, the submission failed with HTTP 502: *"spent its output-token budget on reasoning without producing visible text"*.
  - In the demo's usage log, `ternary-bonsai-2-27b` used 349 to 3,588 reasoning tokens on each of five study guide calls. A very short connection test used 32.
- **Not yet verified:** how often the real model exceeds 300 tokens when grading. Grading is a smaller task than a study guide, so some calls may succeed.
- **Recommended correction:** calculate the limit from the model, as the other features do.

### Finding 3: A slow result is saved but cannot be opened (high)

- **Files:** `client/src/components/QuizzesTab.jsx`, `QuizRunner`, line 29; `server/src/routes/quizzes.js`, line 148
- **What is wrong:** the browser stops waiting after 180 seconds, but the server carries on and saves the result. Submitting again returns an error instead of the saved result.
- **Why it causes the failure:** the user sees a timeout, then "already submitted", and never sees the score. Local models are most at risk because they grade one answer at a time by default (`effectiveProviderConcurrency` returns 1). The logged study guide calls took 17 to 98 seconds each.
- **Evidence** (browser limit shortened to 3 seconds for the test):

  ```
  client gave up after 3006 ms
  server saved anyway: COMPLETED 75
  submit again: 400 "This attempt was already submitted"
  ```

- **Recommended correction:** return the saved attempt when it is already `COMPLETED`, as the shared route does (`sharedQuizzes.js`, lines 163-166). After a timeout, `QuizRunner` should fetch `GET /attempts/:id`.

### Finding 4: The quiz list is not refreshed after submitting (medium)

- **File:** `client/src/components/QuizzesTab.jsx`, `submit` mutation (lines 28-32) and `onExit` (line 761)
- **What is wrong:** a successful submission does not invalidate the `document-quizzes` query.
- **Why it causes the failure:** the list keeps its old attempt count and score.
- **Evidence:** after a successful submission, the screen still showed 8 attempts while the server reported 9.
- **Recommended correction:** invalidate `['document-quizzes', document.id]` and `['progress']` in `onSuccess`.

### Finding 5: The last score disappears after any unfinished attempt (medium)

- **File:** `server/src/routes/quizzes.js`, `GET /quizzes`, lines 60 and 66
- **What is wrong:** attempts are sorted by `finishedAt` descending and only the first is used. PostgreSQL puts empty values first in a descending sort, so an unfinished attempt always wins.
- **Why it causes the failure:** one abandoned or failed attempt hides the "last: X%" badge permanently, even after later successes. Every failure from finding 1 leaves such an attempt.
- **Evidence:** after completing a new attempt with 100%, the API still returned `lastScore: null`.
- **Recommended correction:** add `where: { status: 'COMPLETED' }` to the nested attempts query.

### Finding 6: "Results" never shows the user's own attempts (medium)

- **File:** `client/src/components/QuizzesTab.jsx`, `QuizAttemptsModal` (line 443) and the "Results" button (line 795)
- **What is wrong:** the button only loads attempts made through shared links. The server has endpoints for the user's own attempts (`GET /quizzes/:id/attempts` and `GET /attempts/:id`), but no client code calls them.
- **Why it causes the failure:** a user who has just finished a quiz clicks "Results" and reads "No attempts yet".
- **Evidence:** reproduced in the browser immediately after a 100% submission.
- **Recommended correction:** show "My attempts" and "Shared attempts" separately, using the existing endpoints.

### Finding 7: "Review quiz" on the Progress page opens the wrong page (medium)

- **Files:** `client/src/pages/Progress.jsx`, line 118; `server/src/routes/progress.js`, `recentAttempts`
- **What is wrong:** the link is `/library/<quiz ID>`, but that route expects a document ID (`App.jsx`, line 43).
- **Why it causes the failure:** the saved result cannot be opened from Progress.
- **Evidence:** clicking it showed "Document unavailable: Document not found".
- **Recommended correction:** include `documentId` in the API response and link to the attempt, or at least to `/documents/<documentId>?tab=quiz`.

### Finding 8: Unanswered multiple-choice questions are graded as option A (high, incorrect scores)

- **File:** `server/src/routes/quizzes.js`, `gradeMcq()`, lines 33-39. Also affects `sharedQuizzes.js`, line 231.
- **What is wrong:** `Number('')` and `Number(null)` are both `0` in JavaScript, so a blank answer becomes the first option.
- **Why it matters:** a blank answer scores a point whenever option A is correct. It does not stop results appearing, but it makes them wrong.
- **Evidence:** submitting a two-question quiz with nothing answered scored 50%, in both the owner and shared flows.
- **Recommended correction:** treat `null`, `undefined` and empty text as unanswered before converting to a number.

### Finding 9: Unreadable AI grades are recorded as zero (medium, incorrect scores)

- **File:** `server/src/services/ai/quiz.js`, `gradeShortAnswer()`, lines 589-592
- **What is wrong:** if the AI replies with something other than the expected JSON, the answer gets 0 points and the attempt is marked complete. The code comment says "mark ungraded", but nothing marks it.
- **Why it matters:** correct answers can be shown as wrong, with no way to regrade.
- **Evidence:** when the fake grader replied in plain text, a quiz with reasonable answers was saved as `COMPLETED` with 50%.
- **Recommended correction:** mark the answer as pending so grading can be retried.

### Potential issues (seen in code, not reproduced)

| Issue | Location | Concern |
|---|---|---|
| Old error stays visible during a retry | `QuizzesTab.jsx`, lines 28-32 | `error` is never cleared when resubmitting |
| Answers are lost on page reload | `QuizzesTab.jsx`, lines 16-19 | Answers exist only in memory until grading succeeds |
| Submit shares the AI generation rate limit | `quizzes.js`, line 141; `rateLimit.js` | 60 requests per 15 minutes; multiple-choice-only submissions count too |
| A text score of `"1.5"` is accepted | `ai/quiz.js`, line 584 | Could push a total above 100% |

## 7. Expected and actual behaviour

| Situation | Expected | Actual |
|---|---|---|
| Multiple choice only | Result shown | Result shown |
| Short answers, AI working | Result shown | Result shown |
| One AI grading call fails | Partial result, answers saved, retry offered | Error only, nothing saved |
| Grading takes over 180 seconds | Result shown when ready | Timeout, then "already submitted" |
| Return to the quiz list | New attempt and score shown | Old attempt count, score often missing |
| Click "Results" | Own attempts shown | "No attempts yet" |
| Click "review quiz" in Progress | Attempt opens | "Document not found" |
| Question left blank | 0 points | Graded as option A |

## 8. Failed requests and data checks

| Request | Condition | Response |
|---|---|---|
| `POST /api/attempts/:id/submit` | One AI call fails | 502 |
| Same | AI key rejected | 502 |
| Same | AI rate limit | 429 |
| Same | Tokens used up by reasoning | 502 |
| Same | Submitted again after completion | 400 "already submitted" |
| `GET /api/documents/<quiz ID>` | "review quiz" link | 404 |

### Suspected causes that were ruled out

| Possible cause | Result |
|---|---|
| Submit button or handler | Works |
| Answer storage, question IDs | Correct |
| Endpoint, method, payload format | Match. The server rejects numeric answers, but the client sends text |
| Response format and result screen | Match, and the result renders |
| Database saving | Works once it is reached |
| Authentication | Works, and no failure was seen |
| Errors hidden from the user | No, the error is displayed |
| OCR or login page changes | Neither commit changed the quiz screen, quiz routes or grading code |

## 9. Impact

- **Submission:** any quiz with short answers depends on every AI call succeeding. More short answers mean more chances to fail.
- **Evaluation:** blank answers can gain points (finding 8) and correct answers can lose them (finding 9).
- **Display:** even successful results are hard to find again (findings 4-7).
- **Data:** failed submissions leave unfinished attempts with no answers. Those answers cannot be recovered.

## 10. Recommended fixes

| Priority | Fix | Files and functions |
|---|---|---|
| 1 | Save answers first, isolate AI failures, allow resubmitting | `routes/quizzes.js` submit route; `QuizzesTab.jsx` `QuizRunner` |
| 1 | Set the grading token limit from the model | `services/ai/quiz.js` `gradeShortAnswer` |
| 1 | Return the saved result when already completed; recover after a timeout | `routes/quizzes.js` submit route; `QuizRunner` |
| 1 | Score blank answers as zero | `routes/quizzes.js` `gradeMcq` |
| 2 | Refresh the list and progress after submitting | `QuizzesTab.jsx` `submit.onSuccess` |
| 2 | Calculate the last score from completed attempts only | `routes/quizzes.js` `GET /quizzes` |
| 2 | Show the user's own attempts | `QuizzesTab.jsx` `QuizAttemptsModal` |
| 2 | Fix the "review quiz" link | `Progress.jsx`; `routes/progress.js` |
| 2 | Mark unreadable grades as pending | `services/ai/quiz.js` `gradeShortAnswer` |
| 3 | Clear old errors on retry, keep answers across reloads, validate score range | `QuizRunner`; `gradeShortAnswer` |

None of the priority 1 or 2 fixes needs a schema change. `QuizAttempt.answers` is a JSON field and can hold partial grading in the same way as `SharedQuizAttempt.answers`.

## 11. Testing required to verify the fixes

**Automated (server)**
1. Multiple choice only: completes without calling the AI.
2. One of several AI calls fails: answers and successful grades are saved, and the response says grading is incomplete.
3. Resubmitting grades only the pending answers and completes the attempt.
4. Bad key, rate limit, timeout and empty reply: answers are still saved.
5. Submitting a completed attempt returns the saved result.
6. Blank multiple choice (`''`, `null`, missing) with option A correct: 0 points, for owner and shared quizzes.
7. Reasoning model: the grading request uses a larger token limit.
8. Last score is correct when a newer unfinished attempt exists. This needs a real PostgreSQL test, because mocks do not reproduce the sort order.

**Automated (client)**

9. Result shown on success, partial result shown on incomplete grading, error cleared on retry.
10. List and progress refresh after submitting.

**Manual**

11. Complete a quiz with short answers using the real local model, both running and stopped.
12. Open a past attempt from the quiz list and from Progress.

### Existing test results

The existing quiz tests pass: 37 on the server and 2 on the client. They do not catch these bugs because none tests a failed AI call on the owner's submit route.

## 12. Conclusion

The main defect is confirmed: **the owner's submit route treats any AI grading failure as a failure of the whole quiz**, and saves nothing. The fixed 300-token limit makes that failure likely with reasoning models, and by the same code path an AI server that is switched off would cause it too (not tested separately).

Fix the four priority 1 items first, then the priority 2 display problems, so that results both save and stay visible.

At the time of this report no fixes had been made; see the update at the top.
<!-- -->
