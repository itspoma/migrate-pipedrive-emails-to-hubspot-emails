const fs = require('fs');
const path = require('path');
require('dotenv').config();

// Configuration from environment variables
const API_TOKEN = process.env.PIPEDRIVE_API_TOKEN;
const BASE_URL = process.env.PIPEDRIVE_BASE_URL || 'https://api.pipedrive.com/v1';

// Validate required environment variables
if (!API_TOKEN) {
  console.error('Error: PIPEDRIVE_API_TOKEN environment variable is required');
  console.error('Please create a .env file with your Pipedrive API token.');
  console.error('See .env.example for reference.');
  process.exit(1);
}

const PAGE_LIMIT = 500;
const CSV_DIR = 'csv';
const PERSONS_PER_FILE = 1000;
const CHECKPOINT_FILE = path.join(CSV_DIR, '.checkpoint');

// Specific person IDs to fetch. If empty, fetches all persons.
const SPECIFIC_PERSON_IDS = [];

// Specific message IDs to fetch. If set, ignores person fetching and only fetches these messages.
// Set to empty array [] to disable (and use SPECIFIC_PERSON_IDS or fetch all).
const SPECIFIC_MESSAGE_IDS = [];

/**
 * Makes a GET request to the Pipedrive API.
 * Automatically appends the API token and handles query parameters.
 * Retries on server errors, rate limits, and JSON parse errors.
 */
async function pipedriveGet(path, params = {}, retries = 5) {
  const url = new URL(`${BASE_URL}${path}`);
  url.searchParams.set('api_token', API_TOKEN);

  Object.entries(params).forEach(([key, value]) => {
    if (value !== undefined && value !== null) {
      url.searchParams.set(key, value);
    }
  });

  try {
    const res = await fetch(url);

    // Handle non-OK status codes
    if (!res.ok) {
      // Retry on Server Errors (5xx) or Rate Limits (429)
      if ((res.status >= 500 && res.status < 600) || res.status === 429) {
        throw new Error(`Retryable HTTP Error: ${res.status} ${res.statusText}`);
      }
      
      // Permanent errors (4xx) - throw immediately without retry
      const text = await res.text();
      const err = new Error(`Request failed ${res.status}: ${text}`);
      err.isFatal = true;
      throw err;
    }

    // Read text first to safely handle JSON errors
    const text = await res.text();
    try {
      return JSON.parse(text);
    } catch (parseErr) {
      throw new Error(`JSON parse error: ${parseErr.message}. Response body: "${text.substring(0, 500)}..."`);
    }

  } catch (err) {
    // If explicitly marked as fatal (e.g. 404), do not retry
    if (err.isFatal) {
      throw err;
    }

    if (retries > 0) {
      const delay = 1000;
      console.warn(`Request failed: ${err.message}`);
      console.warn(`  URL: ${url}`);
      console.warn(`  Retrying in ${delay}ms... (Retries left: ${retries})`);
      
      await new Promise(resolve => setTimeout(resolve, delay));
      return pipedriveGet(path, params, retries - 1);
    }

    // Final failure
    console.error(`Final failure for URL: ${url}`);
    if (err.message.includes('JSON parse error')) {
      console.error('  Response causing error was logged in exception message.');
    }
    throw err;
  }
}

/**
 * Fetches all persons (contacts) from Pipedrive.
 * Handles pagination automatically to retrieve the complete list.
 */
async function fetchAllPersons() {
  let persons = [];
  let start = 0;
  let hasMore = true;
  let pageCount = 0;

  while (hasMore) {
    const response = await pipedriveGet('/persons', {
      start,
      limit: PAGE_LIMIT
    });

    persons.push(...(response.data || []));
    pageCount++;

    const pagination = response.additional_data?.pagination;
    hasMore = pagination?.more_items_in_collection;
    start = pagination?.next_start;

    // Show progress
    console.log(`  Fetched ${persons.length} persons (page ${pageCount})...`);
  }

  return persons;
}

/**
 * Fetches a single person by their Pipedrive ID.
 */
async function fetchPersonById(personId) {
  const response = await pipedriveGet(`/persons/${personId}`);
  return response.data;
}

/**
 * Fetches multiple persons by their IDs.
 * Used when SPECIFIC_PERSON_IDS is configured for selective export.
 */
async function fetchSpecificPersons(personIds) {
  const persons = [];
  for (const id of personIds) {
    console.log(`Fetching person ${id}...`);
    const person = await fetchPersonById(id);
    if (person) {
      persons.push(person);
    } else {
      console.warn(`Person ${id} not found`);
    }
  }
  return persons;
}

/**
 * Fetches all email messages associated with a person.
 * Handles pagination and includes full email body content.
 */
async function fetchAllMailMessagesForPerson(personId) {
  let messages = [];
  let start = 0;
  let hasMore = true;

  while (hasMore) {
    const response = await pipedriveGet(`/persons/${personId}/mailMessages`, {
      start,
      limit: PAGE_LIMIT,
      include_body: 1
    });

    messages.push(...(response.data || []));

    const pagination = response.additional_data?.pagination;
    hasMore = pagination?.more_items_in_collection;
    start = pagination?.next_start;
  }

  return messages;
}

/**
 * Fetches a single mail message by its ID.
 */
async function fetchMailMessageById(messageId) {
  const response = await pipedriveGet(`/mailbox/mailMessages/${messageId}`, {
    include_body: 1
  });
  return response.data;
}

/**
 * Escapes a value for safe CSV output.
 * Handles commas, quotes, and newlines according to RFC 4180.
 */
function escapeCsvField(value) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (str.includes(',') || str.includes('"') || str.includes('\n')) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Formats email participants (from/to/cc/bcc) into a readable string.
 * Output format: "Name <email@example.com>; Another <other@example.com>"
 */
function formatEmailParties(parties) {
  if (!parties || !Array.isArray(parties)) return '';
  return parties.map(p => {
    const name = p.name || '';
    const email = p.email_address || '';
    if (name && email) {
      return `${name} <${email}>`;
    }
    return email || name;
  }).filter(Boolean).join('; ');
}

/**
 * Converts HTML email body to plain text.
 * Preserves line breaks, removes tags, and decodes common HTML entities.
 */
function stripHtmlTags(html) {
  if (!html) return '';
  return html
    // Replace <br>, <br/>, <p>, </p>, </div> with newlines
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    // Remove all other HTML tags
    .replace(/<[^>]*>/g, '')
    // Decode common HTML entities
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    // Collapse multiple newlines into double newline
    .replace(/\n{3,}/g, '\n\n')
    // Trim whitespace
    .trim();
}

/**
 * Returns the CSV header row with all column names.
 */
function getCsvHeader() {
  return [
    'personId',
    'personName',
    'messageId',
    'mailThreadId',
    'userId',
    'companyId',
    'subject',
    'snippet',
    'bodyPlainText',
    'body',
    'bodyUrl',
    'from',
    'to',
    'cc',
    'bcc',
    'messageTime',
    'addTime',
    'sentFlag',
    'sentFromPipedriveFlag',
    'readFlag',
    'hasAttachmentsFlag',
    'draft'
  ].join(',');
}

/**
 * Loads the checkpoint (last batch number that was in progress).
 * Returns 0 if no checkpoint exists (fresh start).
 */
function loadCheckpoint() {
  if (fs.existsSync(CHECKPOINT_FILE)) {
    const data = fs.readFileSync(CHECKPOINT_FILE, 'utf8').trim();
    const batch = parseInt(data, 10);
    if (!isNaN(batch) && batch > 0) {
      console.log(`Checkpoint found: resuming from batch ${batch}`);
      return batch;
    }
  }
  return 0;
}

/**
 * Saves the current batch number to checkpoint file.
 */
function saveCheckpoint(batchNumber) {
  fs.writeFileSync(CHECKPOINT_FILE, String(batchNumber));
}

/**
 * Clears the checkpoint file (called when export completes successfully).
 */
function clearCheckpoint() {
  if (fs.existsSync(CHECKPOINT_FILE)) {
    fs.unlinkSync(CHECKPOINT_FILE);
    console.log('Checkpoint cleared');
  }
}

/**
 * Initializes the CSV output directory.
 * Creates the directory if it doesn't exist.
 * If resuming, only cleans files from the resume batch onwards.
 * If fresh start, cleans all existing CSV files.
 */
function initCsvDir(resumeFromBatch = 0) {
  // Create csv directory if it doesn't exist
  if (!fs.existsSync(CSV_DIR)) {
    fs.mkdirSync(CSV_DIR, { recursive: true });
    console.log(`Created directory "${CSV_DIR}"`);
    return;
  }

  // Get all CSV files
  const files = fs.readdirSync(CSV_DIR).filter(f => f.endsWith('.csv'));
  
  if (resumeFromBatch > 0) {
    // Only clean files from resumeFromBatch onwards
    const resumeFilePath = getCsvFilePath(resumeFromBatch);
    const resumeFileName = path.basename(resumeFilePath);
    let cleanedCount = 0;
    
    for (const file of files) {
      // Delete files that are >= resume batch (by name comparison)
      if (file >= resumeFileName) {
        fs.unlinkSync(path.join(CSV_DIR, file));
        cleanedCount++;
      }
    }
    console.log(`Resuming: cleaned up ${cleanedCount} CSV files from batch ${resumeFromBatch} onwards`);
  } else {
    // Fresh start: clean all files
    for (const file of files) {
      fs.unlinkSync(path.join(CSV_DIR, file));
    }
    console.log(`Fresh start: cleaned up ${files.length} existing CSV files in "${CSV_DIR}"`);
  }
}

/**
 * Generates the CSV file path for a given batch number.
 * Files are named like: emails-00001-01000.csv, emails-01001-02000.csv, etc.
 */
function getCsvFilePath(batchNumber) {
  const startPerson = (batchNumber - 1) * PERSONS_PER_FILE + 1;
  const endPerson = batchNumber * PERSONS_PER_FILE;
  return path.join(CSV_DIR, `emails-${String(startPerson).padStart(5, '0')}-${String(endPerson).padStart(5, '0')}.csv`);
}

/**
 * Initializes a new CSV file with the header row.
 */
function initCsvFile(filePath) {
  fs.writeFileSync(filePath, getCsvHeader() + '\n');
  console.log(`CSV file "${filePath}" initialized`);
}

/**
 * Appends a single email message as a row to the CSV file.
 * Extracts and formats all relevant email fields.
 */
function appendEmailToCsv(filePath, personId, personName, msg) {
  const data = msg.data || msg;

  // Validation: Check if body is empty or doesn't contain expected class
  let body = data.body || '';
  if (!body || !body.includes('pipe-mailbody')) {
    const hasAttachments = (data.has_real_attachments_flag === 1 || data.has_real_attachments_flag === true);

    if (hasAttachments) {
      // It's an attachment-only email (or body is missing but attachments exist)
      const attachmentText = 'Attachments present (details not available)';
      const placeholderText = `[No Body] Attachments:\n${attachmentText}`;
      
      // Construct a fake body so the CSV has content
      // We add "pipe-mailbody" class so it passes any future checks/regex if needed
      body = `<div class="pipe-mailbody" style="white-space: pre-wrap;">${placeholderText.replace(/\n/g, '<br>')}</div>`;
      
      // Update data object so it's used in CSV generation
      data.body = body;
      data.bodyPlainText = placeholderText; // Ensure plain text field is also populated
      
      // Update snippet if it's empty
      if (!data.snippet) {
        data.snippet = placeholderText;
      }
      
      console.log(`  Message ${data.id}: Body empty, populated with attachments info (has_real_attachments_flag=1).`);

    } else {
      console.error('Error: Email body missing or invalid format (missing "pipe-mailbody") and no real attachments found.');
      console.error(`  Person ID: ${personId}`);
      console.error(`  Person Name: ${personName}`);
      console.error(`  Message ID: ${data.id}`);
      console.error(`  Subject: ${data.subject}`);
      // console.error(`  Data: ${JSON.stringify(data)}`);
      process.exit(1);
    }
  }

  const row = [
    escapeCsvField(personId),
    escapeCsvField(personName),
    escapeCsvField(data.id),
    escapeCsvField(data.mail_thread_id),
    escapeCsvField(data.user_id),
    escapeCsvField(data.company_id),
    escapeCsvField(data.subject),
    escapeCsvField(data.snippet),
    escapeCsvField(stripHtmlTags(data.body)),
    escapeCsvField(data.body),
    escapeCsvField(data.body_url),
    escapeCsvField(formatEmailParties(data.from)),
    escapeCsvField(formatEmailParties(data.to)),
    escapeCsvField(formatEmailParties(data.cc)),
    escapeCsvField(formatEmailParties(data.bcc)),
    escapeCsvField(data.message_time),
    escapeCsvField(data.add_time),
    escapeCsvField(data.sent_flag),
    escapeCsvField(data.sent_from_pipedrive_flag),
    escapeCsvField(data.read_flag),
    escapeCsvField(data.has_attachments_flag),
    escapeCsvField(data.draft)
  ].join(',');
  fs.appendFileSync(filePath, row + '\n');
}

/**
 * Main entry point.
 * Orchestrates the export process: fetches persons, retrieves their emails,
 * and writes everything to CSV files in batches.
 * Supports resuming from checkpoint if script was interrupted.
 */
async function main() {
  // Check for existing checkpoint
  const resumeFromBatch = loadCheckpoint();
  
  // Clean up and initialize CSV directory
  initCsvDir(resumeFromBatch);

  if (SPECIFIC_MESSAGE_IDS.length > 0) {
    console.log(`Fetching specific messages: ${SPECIFIC_MESSAGE_IDS.join(', ')}`);
    
    // Initialize CSV file (using batch 1)
    const csvFile = getCsvFilePath(1);
    initCsvFile(csvFile);

    let processedCount = 0;

    for (const messageId of SPECIFIC_MESSAGE_IDS) {
      try {
        const msg = await fetchMailMessageById(messageId);
        if (!msg) {
          console.error(`Message ${messageId} not found`);
          continue;
        }

        // Get person details if available
        let personName = '';
        const personId = msg.person_id || '';
        
        if (personId) {
          // Check if we already have this person info (could optimize with cache, but simple is fine for now)
          // For now, just fetch every time to be safe
          try {
            const person = await fetchPersonById(personId);
            if (person) {
              personName = person.name;
            }
          } catch (err) {
            console.warn(`Could not fetch person ${personId}: ${err.message}`);
          }
        }

        appendEmailToCsv(csvFile, personId, personName, msg);
        console.log(`Saved message ${messageId} to ${csvFile}`);
        processedCount++;
      } catch (err) {
        console.error(`Error fetching message ${messageId}:`, err);
        // Continue with next message instead of exiting
      }
    }
    
    console.log(`Done! ${processedCount} emails saved.`);
    return;
  }

  let persons;
  if (SPECIFIC_PERSON_IDS.length > 0) {
    console.log(`Fetching specific persons: ${SPECIFIC_PERSON_IDS.join(', ')}`);
    persons = await fetchSpecificPersons(SPECIFIC_PERSON_IDS);
  } else {
    console.log('Fetching all persons...');
    persons = await fetchAllPersons();
  }
  console.log(`Found ${persons.length} persons`);

  const total = persons.length;
  let totalEmails = 0;
  let currentBatch = 0;
  let currentCsvFile = null;
  
  // Calculate starting index based on checkpoint
  const startIndex = resumeFromBatch > 0 ? (resumeFromBatch - 1) * PERSONS_PER_FILE : 0;
  
  if (startIndex > 0) {
    console.log(`Skipping first ${startIndex} persons (already processed in previous batches)`);
  }

  for (let i = startIndex; i < persons.length; i++) {
    // Check if we need to start a new CSV file
    const batchNumber = Math.floor(i / PERSONS_PER_FILE) + 1;
    if (batchNumber !== currentBatch) {
      currentBatch = batchNumber;
      currentCsvFile = getCsvFilePath(batchNumber);
      initCsvFile(currentCsvFile);
      // Save checkpoint when starting a new batch
      saveCheckpoint(batchNumber);
    }

    const person = persons[i];
    const progress = ((i + 1) / total * 100).toFixed(1);
    console.log(`[${progress}%] (${i + 1}/${total}) Fetching emails for person ${person.id} – ${person.name}`);
    
    const mailMessages = await fetchAllMailMessagesForPerson(person.id);
    
    // Write each email to CSV
    for (const msg of mailMessages) {
      let messageToWrite = msg;
      
      // If body is empty/invalid AND we have attachments flag but no attachments data
      // fetch the full message to get attachment details
      const body = msg.body || '';
      const bodyInvalid = !body || !body.includes('pipe-mailbody');
      const hasRealAttachments = (msg.has_real_attachments_flag === 1 || msg.has_real_attachments_flag === true);
      
      // We assume attachments are missing if the array is absent or empty
      const attachmentsMissing = !msg.attachments || msg.attachments.length === 0;

      if (bodyInvalid && hasRealAttachments && attachmentsMissing) {
        console.log(`    Fetching full details for message ${msg.id} (body empty, has real attachments)...`);
        try {
          const fullMsg = await fetchMailMessageById(msg.id);
          if (fullMsg) {
            messageToWrite = fullMsg;
          }
        } catch (e) {
          console.error(`    Failed to fetch full message ${msg.id}:`, e.message);
        }
      }

      appendEmailToCsv(currentCsvFile, person.id, person.name, messageToWrite);
    }
    
    totalEmails += mailMessages.length;
    console.log(`  Found ${mailMessages.length} emails (total: ${totalEmails})`);
    // mailMessages is now garbage collected after this iteration
  }

  // Clear checkpoint on successful completion
  clearCheckpoint();

  const totalFiles = Math.ceil(total / PERSONS_PER_FILE);
  console.log(`Done! ${totalEmails} emails saved across ${totalFiles} files in "${CSV_DIR}/"`);
}

main()
  .then(() => console.log('Script finished successfully'))
  .catch(err => {
    console.error('Error:', err);
    process.exit(1);
  });
