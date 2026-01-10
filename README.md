# AutoSupply – Installation Guide

This document contains all necessary steps that are to be taken to try out AutoSupply, your own personal AI agent for procurement workflows.

---

## 1. Getting a GROQ API Key

### Steps
1. Visit https://groq.com and click on Start building
2. After signing up, go to https://console.groq.com
3. Navigate to **API Keys**
4. Click **Create API Key**
5. Give your API Key a display name and set an expiration
6. Copy the API Key to your clipboard

![alt text](images/API_KEY.gif)

---

## 2. Getting a Gmail App Password 

### Steps
1. Enable **2‑Step Verification** on your Google account
2. Go to https://myaccount.google.com/apppasswords
3. Create a new password by giving it a title
4. Copy the 16‑character password to your clipboard

![alt text](./images/App_Password.gif)

---

## 3. Downloading the Repository & Loading the Chrome Extension

### Steps
1. Download the GitHub repository as ZIP
2. Extract it locally
3. Open Chrome and go to:
   ```
   chrome://extensions
   ```
4. Enable **Developer Mode**
5. Click **Load unpacked**
6. Go to the extracted repository folder and select the folder titled "extension"

✅ You should now see **AutoSupply Agent** installed.

---

## 4. Backend Environment Setup (`.env`)

### Steps
1. Navigate into the backend folder
2. Create the .env file
3. Open `.env` and add:
   ```env
   GROQ_API_KEY="Replace this with your Groq API Key"
   MAIL_USER="Replace this with the Email you generated an app password for"
   MAIL_PASS="Replace this with the 16 character password you copied"
   ```

⚠️ The backend will **exit immediately** if the Groq API key is missing.

---

## 5. Running the Backend Server

### Steps
1. Open a New Terminal from the Github Repository Project Root
2. Run the following commands:
```bash
cd autosupply-backend
npm install
node server.js
```

Expected output:
```
AutoSupply backend running on http://localhost:3001
```

---

## 6. Opening a Sample Inventory (Google Sheets)

### Requirements
- Must be a **Google Sheet**
- Must be **publicly viewable**
- Can be a published (`/pubhtml`) sheet or standard sheet

### Steps
1. Go to one of the demo inventories we have created on google sheets : 
- [Automobile Manufacturer](https://docs.google.com/spreadsheets/d/1wvbPhNgF_zJDmZujBY8epVd7-rTiLQC-P4Z-mT7Ak-c/edit?usp=sharing)

- [Pharmacy](https://docs.google.com/spreadsheets/d/1W4Iaz0IcIA18Q7rc-b2YlcWiHywF2H230V7iwzGB-CY/edit?usp=sharing)

---

## 7. Running the AutoSupply Agent

### Steps
1. Open the Google Sheet in Chrome
2. Click the Extension Dropdown
3. Select AutoSupply
4. Click **Run Agent**
---

## Note : 
Groq may show rate limiting errors on the server.js console for daily usage limits on the free tier. To deal with this, go to Groq and upgrade to a pay-as-you-go tier API key. The API key will not charge you as long as you are under the daily usage limits, and you can refer to table attached in our report document.