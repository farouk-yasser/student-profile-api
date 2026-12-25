# AI Workflow

## 1. How I used AI

I used Claude to help me start the project, set up the TypeScript and Express structure, and write the first version of some tests.

I also used ChatGPT to discuss ideas and understand parts of the implementation that I was not familiar with, especially SQLite in Node.js.

I reviewed the project requirements and focused on how the student profile should work.

Some decisions I worked on were:

- Keeping old information instead of deleting it.
- When a student adds a new goal, the old goal should be replaced but still kept in the history.
- Avoiding applying the same note more than once.
- Making sure the extracted data is checked before saving it.

## 2. How I used AI during development

I used AI to help me think about how to extract information from student notes and organize it into skills, interests, experiences, and goals.

One issue I noticed was with this example:

"I want to learn Rust"

The extractor could classify it as a goal because it contains "want to".

But I think it should be treated as learning-related information, not a personal goal.

After reviewing the issue, I changed the order of the extraction rules so that "want to learn" is checked before the general goal rule.

I also reviewed other examples to check how the rules handle different types of notes:

- "I am learning React"
- "I want to become a backend developer"
- "I built a Discord bot using TypeScript"

This helped me understand why the order of the rules matters.

Another important case was when a student says "dropped React". The interest should become inactive instead of being deleted completely.

## 3. What I would improve for 50,000 students

If the API had 50,000 students using it, I think there would be some challenges.

First, performance could become an issue if many students send notes at the same time. I would improve database indexing and use background jobs for processing.

Second, using an external AI API for every request could increase costs and cause rate limits. I would consider caching and keeping the rule-based extractor as a fallback.

Third, SQLite might not be the best choice for this number of users and concurrent updates. I would consider moving to PostgreSQL.

I would also add better logging and monitoring to make it easier to find errors and track problems.
