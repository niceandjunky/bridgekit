# Bridgekit: Business & System Overview

**Document Path:** `/docs/business/overview.md`  
**Audience:** Senior Leadership Team & AI Specification Context  
**Status:** Draft (Scoping Phase)

---

## 1. Executive Summary
**Bridgekit** is an internal integration platform designed to automate data movement across our core business systems. Its primary goal is to eliminate manual data entry, reduce human error, and ensure information stays synchronized across departments in real time.

---

## 2. Connected Ecosystem
Bridgekit acts as a central hub connecting five core operational domains:
* **Recruitment:** Candidate tracking and hiring workflows.
* **HR:** Employee records, onboarding, and status changes.
* **Training Records:** Compliance tracking, certifications, and course completions.
* **CRM:** Client relationships, accounts, and communications.
* **Booking System:** Scheduling, resource allocation, and appointments.

*(Note: Specific vendor names, data mappings, and privacy/GDPR controls will be maintained in separate technical and compliance specifications.)*

---

## 3. How Bridgekit Works
Bridgekit operates as a "digital courier" using two methods to move data:
1. **Instant Updates (Webhooks):** When an event happens in one system (e.g., a candidate is hired in Recruitment), Bridgekit immediately catches that update, formats the data to match the destination system's rules, and delivers it.
2. **Scheduled Checks (Hourly Polling):** For systems that do not send instant notifications, Bridgekit checks for new updates on an automated schedule (configurable frequency default hourly).

---

## 4. Key Business Benefits & Safeguards
* **Complete Audit Trail ("Core" Ledger):** Every single data transfer is recorded step-by-step—from the moment data is received, to how it is formatted, to whether the destination system accepted it. This guarantees full visibility and accountability.
* **Built-In Resilience:** If a third-party system goes offline temporarily, Bridgekit isolates the issue so other integrations keep running. It automatically retries failed deliveries up to three times before flagging an issue for review.
* **Safe Testing Mode:** Bridgekit includes an offline simulation mode, allowing the team to test new workflows and validate business rules safely without affecting live business data.
* **AI-Ready Architecture:** The audit ledger is exposed via the Model Context Protocol (MCP), enabling AI tools to inspect transaction logs, assist with troubleshooting, and help generate future workflow specifications safely.

---

## 5. Current Scope & Next Steps
Bridgekit is currently in the **early scoping and architecture phase**. 
* **In Progress:** Defining high-priority data flows between the five core systems and finalizing business validation rules.
* **Upcoming:** Establishing operational alerting procedures for failed syncs and publishing a dedicated Data Privacy & Protection specification.
