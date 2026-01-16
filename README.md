# Pipedrive Emails Export

Export email messages from Pipedrive to CSV files for CRM migration.

## The Problem

When companies migrate from Pipedrive to another CRM (like HubSpot, Salesforce, etc.), they often discover a critical limitation: **Pipedrive doesn't provide a way to export email history**.

This is a significant issue because:
- Companies typically have **thousands of contacts** with associated email communications
- Email history contains **hundreds of thousands of messages** with valuable business context
- Losing this data means losing important customer communication records, deal context, and institutional knowledge

## The Solution

This script uses the Pipedrive API to:
1. Fetch all persons (contacts) from your Pipedrive account through API
2. Retrieve all email messages associated with each person
3. Export everything to CSV files that can be imported into other CRM systems

## Screenshots

**Fetching all persons from Pipedrive:**

![Fetching all persons](screenshots/screenshot-fetching-all-persons.png)

**Fetching emails for each person:**

![Fetching emails](screenshots/screenshot-fetching-emails.png)

## Features

- **Memory-optimized**: Processes emails in batches and writes to disk incrementally — doesn't load all emails into memory at once
- **Handles large datasets**: Splits output into multiple CSV files (1,000 persons per file)
- **Checkpoint & Resume**: Automatically saves progress and resumes from where it left off if interrupted
- **Progress tracking**: Shows percentage completion and running totals
- **Automatic pagination**: Handles Pipedrive API pagination seamlessly
- **Plain text extraction**: Converts HTML email bodies to plain text for easier processing

## Performance

Real-world benchmark:
- **15,000 contacts** and **~600,000 emails** exported in approximately **25 minutes**

## Installation

1. Clone this repository:
   ```bash
   git clone https://github.com/itspoma/pipedrive-emails-export.git
   cd pipedrive-emails-export
   ```

2. Install dependencies:
   ```bash
   npm install
   ```

3. Create your environment file:
   ```bash
   cp .env.example .env
   ```

4. Add your Pipedrive API token to `.env`:
   ```
   PIPEDRIVE_API_TOKEN=your_api_token_here
   ```

   You can find your API token in Pipedrive under: **Settings → Personal preferences → API**

## Usage

Run the export:

```bash
npm start
```

Or directly with Node.js:

```bash
node export-emails-from-pipedrive.js
```

The script will:
1. Fetch all persons from your Pipedrive account
2. For each person, fetch all associated email messages
3. Save emails to CSV files in the `csv/` directory

### Exporting Specific Contacts

To export emails for specific persons only, edit the `SPECIFIC_PERSON_IDS` array in `export-emails-from-pipedrive.js`:

```javascript
const SPECIFIC_PERSON_IDS = [12345, 67890]; // Add person IDs here
```

### Checkpoint & Resume

The script automatically saves progress and can resume from where it left off if interrupted (e.g., network error, system restart, Ctrl+C).

**How it works:**
- A `.checkpoint` file is created in the `csv/` directory tracking the current batch
- If the script is interrupted, simply run it again — it will automatically detect the checkpoint
- Completed batches (CSV files) are preserved; only the interrupted batch is restarted
- The checkpoint is cleared automatically when export completes successfully

**Example:**
```
# Script stops at person 2,500 (batch 3)
# On restart:
Checkpoint found: resuming from batch 3
Skipping first 2000 persons (already processed in previous batches)
Resuming: cleaned up 1 CSV files from batch 3 onwards
```

To force a fresh start (ignore checkpoint), delete the `.checkpoint` file:
```bash
rm csv/.checkpoint
```

## Output Format

CSV files are created in the `csv/` directory with the naming pattern:
- `emails-00001-01000.csv` (persons 1-1000)
- `emails-01001-02000.csv` (persons 1001-2000)
- etc.

### CSV Columns

| Column | Description |
|--------|-------------|
| `personId` | Pipedrive person ID |
| `personName` | Contact name |
| `messageId` | Unique email message ID |
| `mailThreadId` | Email thread ID |
| `userId` | Pipedrive user ID |
| `companyId` | Company ID |
| `subject` | Email subject line |
| `snippet` | Short preview of the email |
| `bodyPlainText` | Email body converted to plain text |
| `body` | Original HTML email body |
| `bodyUrl` | URL to the email body (if available) |
| `from` | Sender (name and email) |
| `to` | Recipients |
| `cc` | CC recipients |
| `bcc` | BCC recipients |
| `messageTime` | When the email was sent/received |
| `addTime` | When the email was added to Pipedrive |
| `sentFlag` | Whether the email was sent (vs received) |
| `sentFromPipedriveFlag` | Whether sent from Pipedrive |
| `readFlag` | Whether the email was read |
| `hasAttachmentsFlag` | Whether the email has attachments |
| `draft` | Whether the email is a draft |

## Requirements

- Node.js 18.0.0 or higher
- Pipedrive API token with access to persons and mail

## License

MIT License - see [LICENSE](LICENSE) for details.

## Author

**Roman Rodomansky** - [itspoma@gmail.com](mailto:itspoma@gmail.com)
