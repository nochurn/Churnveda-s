# Secure my app

Give this file to Claude and it will check your app for the security holes that AI-built apps often ship with, then fix them with you.

**Works with:** Claude Code, or any coding agent that can read your project. It suits most web apps, whatever they are built with.

---

## Part A: For you

1. **Save your work first.** Commit your code to Git, or make a copy of the project folder.
2. **Put this file in your project folder**, next to your code.
3. **Open Claude Code in that folder and paste this:**

```text
Read SECURE_MY_APP.md and follow Part B. Start with Step 1. Do not change any code until I approve your report.
```

4. **Read the report.** Claude lists what it found, worst first, before it changes anything.
5. **Reply with what to fix.** For example: "Fix all the Critical ones" or "Fix S1 and S4".
6. **Do the jobs only you can do.** They are at the end of this file.

**Using the Claude app instead?** Attach this file and your main code files, then paste the same message. Claude can only check the files you share.

> **Already found a leaked key?** Replace it in that service's dashboard now, before anything else. Deleting it from your code is not enough, because someone may already have copied it.

---

## Part B: Instructions for Claude

### Your goal

Find the ways a stranger, a bot or a normal logged-in user could steal data, spend the owner's money or do something they should not be allowed to do. Then close them, starting with the most dangerous.

### Rules

1. Do not change anything until you have shown the report and the user has said what to fix.
2. Give evidence. For every problem, name the file and line, or the command output that shows it. If you could not check something, write "Not checked" and say why. Never guess.
3. Skip what does not apply. Mark it "Not needed" with a short reason. Do not add a service, library or feature just because this list mentions it.
4. Make the smallest fix that works, using the tools and style already in the project.
5. Fix one thing at a time. Test it, then move to the next. If the project uses Git, ask before you commit.
6. Work on a local or test copy. Never run tests, migrations or destructive commands on the live app or its real data without a clear yes.
7. Never print passwords, keys or personal data in the chat, code comments or logs.
8. Explain in simple words. The user may not be a developer.
9. Only test an app the user owns or has permission to test. Test locally with fake accounts.
10. If you find a live secret, tell the user straight away. Show only its type, location and last 4 characters.

### Step 1: Understand the app

Read the project first. Work out the framework, database, login method, hosting and outside services. Then ask only what the code cannot tell you:

- Is the app live, and does it have real users?
- Does it take payments or store sensitive data, such as health, ID or location details?
- What user types exist (visitor, user, admin), and what should each one be able to do?

### Step 2: Check everything below

#### Keys and secrets

- **S1. Secrets in the browser.** Search the source and the built files for keys. Anything in frontend code is public, including variables starting with `VITE_`, `NEXT_PUBLIC_` or `EXPO_PUBLIC_`. Move secret keys to the server and call the outside service from there.
- **S2. Public or secret?** Do not flag every key. Stripe `pk_` and Supabase `sb_publishable_` keys are meant to be public. Stripe `sk_`, Supabase `sb_secret_` and `service_role`, and AI provider keys must never reach the browser. Supabase plans to retire its older `anon` and `service_role` keys in early 2027, so note it if the app still uses them.
- **S3. Secrets in Git.** Check that `.env` files are ignored, and look for keys in past commits. A key that was ever committed must be replaced.
- **S4. Secrets in other places.** Check logs, error messages, public source maps and mobile app builds.

#### Login and accounts

- **S5. Password storage.** Use a trusted login service, or hash with Argon2id using at least 19 MiB of memory, 2 iterations and 1 degree of parallelism. Never store plain, encrypted, MD5 or SHA-256 passwords. Plan how existing passwords will move over.
- **S6. Login cookies.** Set `HttpOnly`, `Secure` and `SameSite`. Do not keep long-lived login tokens in `localStorage`.
- **S7. Tokens.** The server must verify the signature, expiry and algorithm of every JWT, not just decode it.
- **S8. Password reset.** Links must be random, expire and work once. Show the same message whether or not the email exists.
- **S9. OTP codes.** They must expire, work once and lock after a few wrong tries.
- **S10. Sessions.** Logout must end the session on the server. Changing a password should end the other sessions.

#### Who can see and do what

- **S11. Login checks on the server.** List every API route and server action. Each one must be private unless it is meant to be public. Hiding a page or button is not protection.
- **S12. Other people's data.** For every route that takes an ID, check that the record belongs to the person asking. Changing `/orders/101` to `/orders/102` must not show someone else's order.
- **S13. Roles.** Check admin rights on the server for every admin action. Users must not be able to change their own role.
- **S14. Database rules.** If the browser talks to the database directly, such as with Supabase or Firebase, turn on row-level security or security rules for every table and storage folder. Read the rules too: "allow everyone" is the same as having none.
- **S15. Extra fields.** Accept only the fields you expect. A user must not be able to send `role: admin`, `price: 1` or another person's `user_id`.

#### What users type and upload

- **S16. SQL and NoSQL injection.** Use parameterised queries everywhere. For column names and sort order, allow only values from a fixed list.
- **S17. Script injection (XSS).** Find raw HTML output, such as `dangerouslySetInnerHTML`, `innerHTML` and `v-html`. Remove it or clean the content first.
- **S18. Server-side validation.** Check type, length and range on the server, even if the form already checks them.
- **S19. File uploads.** Limit size and type, check the real content, rename files, and keep private files private.
- **S20. Links the server opens.** If users can give a URL that the server fetches, block internal and private addresses.
- **S21. Commands and file paths.** User input must never build a shell command or a file path.
- **S22. Forged requests (CSRF).** If login uses cookies, protect every action that changes data.

#### Bots, bills and payments

- **S23. Rate limits.** Limit login, signup, OTP, password reset, search, upload and AI routes. Limit by account as well as by IP address.
- **S24. AI costs.** Set a daily limit per user, a maximum input size and a maximum output length.
- **S25. Prices.** Calculate every price and discount on the server. Never trust an amount sent by the browser.
- **S26. Payment webhooks.** Verify the signature, and ignore the same event if it arrives twice. Never mark an order paid because the browser opened a success page.

#### AI features, if the app has any

- **S27. Prompt injection.** Treat user text, web pages, files and model output as untrusted. None of them may decide who has permission to do something.
- **S28. AI tools.** An AI feature must have only the current user's access. Ask the user before it deletes, pays or sends.
- **S29. System prompts.** Assume users can read them. Keep keys and private data out.

#### Setup and dependencies

- **S30. Error pages.** Turn off debug mode in production. Show users a simple message and keep the details in private logs.
- **S31. CORS.** Allow only your own sites. Never let any website make logged-in requests.
- **S32. HTTPS and headers.** Force HTTPS. Add a content security policy, `X-Content-Type-Options` and protection against framing. Test them, because a strict policy can break pages.
- **S33. Packages.** Run the package audit tool and commit the lockfile. Check that every package is real and is the one intended, because AI can invent package names.
- **S34. Leftovers.** Remove test accounts, default passwords, seed routes, open admin panels and unused endpoints.
- **S35. Security logs.** Record failed logins, role changes and admin actions, without passwords or tokens.

### Step 3: Show the report, then stop

Use one table, worst first:

| ID | Problem | Where | What could happen | Fix | Effort |
|---|---|---|---|---|---|

- **Critical:** a stranger can get in, read data or spend money right now.
- **High:** a normal user can reach other people's data or admin actions.
- **Medium:** it needs special conditions.
- **Low:** extra protection.

After the table, list what is already safe, what is not needed and what you could not check. Then ask the user which ones to fix.

### Step 4: Fix in this order

1. Leaked secrets. The user replaces the key, then you move it to the server.
2. Open databases, missing login checks and access to other people's data.
3. Login, passwords, payments and injection.
4. Rate limits and AI spending limits.
5. Headers, packages, logs and leftovers.

### Step 5: Prove it works

Do not say something is fixed until you have tested it. Show the result of each test:

- [ ] Build the app and search the output for every secret type found. Nothing should appear.
- [ ] Log in as User A and ask for User B's record. It must be refused.
- [ ] Call an admin route as a normal user, then logged out. Both must be refused.
- [ ] Query each database table directly with only the public key. Private rows must not come back.
- [ ] Type `' OR '1'='1` into the main inputs locally. It must be treated as plain text.
- [ ] Go past the rate limit. The server must answer with a 429 error.
- [ ] Send a changed price and an extra `role` field. Both must be ignored or refused.
- [ ] Use the app normally: signup, login, payment and logout must still work.

### Step 6: Finish

End with four short lists: what you fixed, what you tested, what is still open, and what the user must do themselves.

---

## Only you can do these

- [ ] Replace every leaked key in its own dashboard, then delete the old one.
- [ ] Set a hard spending limit where the service offers one, and a billing alert everywhere else.
- [ ] Turn on two-step login for GitHub, hosting, database, domain, email and payment accounts.
- [ ] Remove old team members and apps you no longer use.
- [ ] If real user data may have leaked, get expert help and check what the law requires you to do.

## What this file cannot do

This finds common problems. It does not prove that an app is safe, and it is not a professional security test. If your app handles payments, health data or a lot of personal information, have a security expert test it before launch.

---

Made by [@ai.with.etqad](https://www.instagram.com/ai.with.etqad/). Share it with someone who is building an app with AI.
