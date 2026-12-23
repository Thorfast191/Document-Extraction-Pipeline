# Data processing summary

> **DRAFT. Not legal advice.** A summary for customers, not a contract. Customers who need a data
> processing agreement must get one written by a qualified person. Every [bracket] must be filled in.

- **Roles.** The customer decides why invoices are processed. We process them on the customer's behalf.
- **What.** Invoices and everything printed on them: names, addresses, bank details, amounts, what was bought.
- **Why.** To read, check, correct and export values. Nothing else. We do not train AI models on them.
- **Where.** [Server location]. Backups: [location].

| Who helps us | What they get | Where | How long they keep it |
|---|---|---|---|
| [AI provider] | A picture of each page | [ ] | [ ] |
| [Server provider] | Everything, on a server we control | [ ] | Until we delete it |
| [Backup storage] | Encrypted backups it cannot open | [ ] | [30] days |
| [Email provider] | Email addresses, names of companies, links to sign in | [ ] | [ ] |

**How it is protected**

- Every company's data is separated in the database itself, not only in the website's code.
- Encrypted connections. Backups are encrypted, and the key is not on the server.
- Files are never publicly reachable, and only go to signed-in people of the right company.
- Uploaded files are opened in a separate process that is not given any password.
- Logs hold no invoice contents, values or file names.
- Every correction, approval, export and deletion is recorded with who and when.

**Deleting.** An invoice: at once, with its images and values. The whole account: at once. Backups: [30]
days later.

**If something goes wrong,** we tell the customer without delay, [within 48 hours] of finding out.
