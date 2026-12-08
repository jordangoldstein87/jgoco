# Alyssa's portal: setup

The page at `jgoco.me/alyssa/` holds no personal data. Everything comes from the job leads Sheet at runtime, through an Apps Script backend, behind a passcode. Secrets live only in Script Properties, never in this repo.

There are two Apps Script projects:

| Project | File | Runs as | What it does |
|---|---|---|---|
| **Portal backend** | `backend/Code.gs` | You (Jordan) | Leads, resumes, AI reads, company research, contacts, commutes |
| **Gmail drafter** (optional) | `backend/Drafter.gs` | Alyssa | Saves emails to *her* Gmail Drafts after she signs in once |

## 1. Create the backend project

1. Go to [script.google.com](https://script.google.com) → **New project**. Name it `Alyssa portal backend`.
2. Delete the sample code, paste all of `backend/Code.gs`, and save.

## 2. Set the Script Properties

**Project Settings** (gear icon) → **Script Properties** → **Add script property**. Type these in yourself:

| Property | Value |
|---|---|
| `SHEET_ID` | The ID from the Sheet's URL (the long part between `/d/` and `/edit`) |
| `PASSCODE` | What Alyssa will type on the gate. Make it long, and send it to her privately |
| `ANTHROPIC_API_KEY` | Your Anthropic API key |
| `HOME_ORIGIN` | Where commutes start: her neighborhood or a nearby intersection, not her street address |
| `SEARCH_GOAL` | One phrase for the AI, e.g. `an HR, people ops or training/L&D role in the Los Angeles area paying $100K+` |

Optional:

| Property | What it turns on |
|---|---|
| `AI_DAILY_LIMIT` | AI requests per day (default 40). Each AI read, company read, contact search, tailoring and email draft uses one |
| `MAPS_API_KEY` | Live-traffic commutes (Routes API) and exact office addresses plus Google ratings (Places API (New)). Without it, the built-in Maps service still gives commute times |
| `APOLLO_API_KEY` | Apollo people and company data on every job: who works in HR, recruiting and leadership there, plus the company's size and industry. Use a key that can run **people search**, **people match** and **organization enrich** (a master key works) |
| `APOLLO_DAILY_LIMIT` | Apollo credits the portal may spend per day (default 20). The people search is free. Each company look-up and each **Get email** costs one credit |
| `HUNTER_API_KEY` | A **Verify** button that checks whether a found email address is deliverable (hunter.io) |

### If you add `MAPS_API_KEY`

1. In [Google Cloud console](https://console.cloud.google.com), pick or create a project with billing turned on.
2. **APIs & Services → Library**: enable **Routes API** and **Places API (New)**.
3. **APIs & Services → Credentials → Create credentials → API key**. Under **API restrictions**, choose **Restrict key** and tick only those two APIs. Leave application restrictions at **None**: the calls come from Google's Apps Script servers, which have no fixed address.
4. Paste the key into Script Properties as `MAPS_API_KEY`. It is only used server-side, so Alyssa's browser never sees it.

## 3. Check the setup

In the editor, choose the function `selfTest` → **Run**. Approve the permissions (Sheets, external requests, Maps). The log should show the number of leads and resume roles. It never prints secret values.

The first run adds the portal's own columns to the `Leads` tab, **after column L**: Portal ID, Starred, Date applied, Follow-up date, Private notes, Portal updated. Columns A–L stay exactly as the nightly agent writes them. The script also creates these tabs as needed: `Tailored Resumes`, `AI Reads`, `Company Reads`, `Contacts`, `Commutes`, `Outreach`, `Apollo`.

**Two lists.** The portal reads the `Leads` tab (the main list) and, if it exists, an `Under 90K` tab with the same A–L headers: good-fit roles that pay less, kept apart so they never crowd the main list. The nightly search fills it; the portal shows it behind an **Under $90K** switch on the jobs page. The nightly email reads only `Leads`.

**Other paths.** A third list, from an `Other Paths` tab with the same A–L headers: roles outside HR that use her people, training and hospitality operations background (restaurant GM or AGM, hotel operations, guest experience or service standards, opening-team trainer, district manager, people-and-operations roles). On that list the search button reads **Find other paths now** and adds rows only to `Other Paths`; the nightly search adds a few there too. In the Apps Script editor, `scanOtherNow` runs the same search by hand.

**Dead links.** Each job's posting link is opened in the background when the portal loads (at most every 12 hours a job; closed ones every 3 days), and the result is saved in a `Link Checks` tab. A job whose posting has closed (404 or 410, an "expired" or "no longer accepting applications" page, or a redirect to an error or home page), or whose link is only a search-results page, comes off her lists. The Sheet row stays, and the job comes back if a later check finds it open. Some job boards (Indeed, ZipRecruiter, CareerBuilder) block automated checks. Those jobs stay on the list with a **Find it on Google** button. **Find new jobs now** opens every link it finds and adds only the ones confirmed live. In the Apps Script editor, `checkLinksNow` checks every link and logs the result.

## 4. Deploy the backend

**Deploy → New deployment** → type **Web app**:

- Execute as: **Me**
- Who has access: **Anyone**

Copy the **Web app URL** (it ends in `/exec`).

To ship code changes later: paste the new `Code.gs`, then **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**. The URL stays the same.

## 5. Point the page at it

In `alyssa/api.js`, set `api:` to that `/exec` URL. The URL is fine to commit. The passcode and keys are not.

```js
AK.config = {
  api: "https://script.google.com/macros/s/…/exec",
  drafter: ""
};
```

## 6. (Optional) The Gmail drafter

This lets Alyssa press **Save to Gmail drafts** and find the email in her own Drafts. Without it, **Open in Gmail** still opens a filled-in compose window in whatever Google account she's signed into.

1. New Apps Script project → name it `Alyssa Gmail drafter` → paste `backend/Drafter.gs`.
2. **Project Settings** → tick **Show "appsscript.json" manifest file in editor**. Replace that file with:

   ```json
   {
     "timeZone": "America/Los_Angeles",
     "runtimeVersion": "V8",
     "exceptionLogging": "STACKDRIVER",
     "oauthScopes": [
       "https://www.googleapis.com/auth/gmail.compose",
       "https://www.googleapis.com/auth/userinfo.email",
       "https://www.googleapis.com/auth/script.external_request"
     ],
     "webapp": { "executeAs": "USER_ACCESSING", "access": "ANYONE" }
   }
   ```

3. Script Properties: `PORTAL_API` = the backend's `/exec` URL from step 4.
4. **Deploy → New deployment → Web app**: Execute as **User accessing the web app**, Who has access **Anyone with Google account**. Copy its `/exec` URL into `drafter:` in `api.js`.
5. The first time Alyssa saves a draft, Google asks her to sign in and allow "manage drafts". Because this is a personal script, Google shows **"Google hasn't verified this app"**. She clicks **Advanced → Go to Alyssa Gmail drafter**. The script can create drafts only: it can't read her mail, and nothing is ever sent.

## 7. Preview, then publish

Copy `site/alyssa/` into `dist/alyssa/` (or run `build-dist.sh`), review the branch, and merge. Then send Alyssa `https://jgoco.me/alyssa/` and the passcode, separately.

## Good to know

- **Opening a job researches it.** The first time a job is opened the portal runs the AI read, company research, contact search and the Apollo look-up together: up to 3 AI requests and up to 2 Apollo credits (one per company domain looked up, cached after that). Everything is cached in the Sheet, so opening it again is free. **Search again** or **Refresh** spends one more.
- **Find new jobs now** (top of the Jobs page) runs the same kind of search as the nightly scan, on demand: one AI request with up to 8 web searches, about 1–3 minutes. New jobs are added to the end of the Leads tab (or the Under 90K tab when the listed pay tops out under about $90K) in the same A–L layout, never changing existing rows. It can run once every 20 minutes.
- **Edit as PDF.** In the Resume studio, "Edit as PDF & export" shows the printed page with every line editable: click and type, Enter for a new bullet, Backspace on an empty one or the red ✕ to remove a line. "Save this version" keeps the tailored copy; Print / Save as PDF prints exactly what is on the page.
- **AI calls** use `claude-sonnet-5-5`.
- **Company research** uses Claude's web search. Glassdoor blocks scraping, so ratings and themes come from pages the search can read, with links. The portal also gives one-tap links to Glassdoor, Indeed, Reddit and news.
- **Contact search** reports only published work contacts. Guessed emails are labeled **Pattern guess: verify**.
- **Long AI requests** (company research, contact search) can take up to a minute or two. If Apps Script's fetch times out, the page shows a friendly error with **Try again**.
- **Saving the base resume** first copies the old `Base Resume` tab to a hidden `Base Resume backup <date>` tab.
- **Wrong passcodes**: 25 within 15 minutes lock the portal for 15 minutes.
