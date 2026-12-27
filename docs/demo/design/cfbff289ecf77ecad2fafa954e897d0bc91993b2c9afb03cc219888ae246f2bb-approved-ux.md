## Screen inventory

### Mobile App (iOS & Android)
*   **Dashboard**: Overview of current financial health, recent transactions, and high-level yield/reward summaries.
*   **Yield Optimization Screen**: Displays user's current account balances, current interest rates, and a list of suggested high-yield alternatives from the Bank Intelligence Engine.
*   **Smart Card Selector**: A real-time input interface where users enter a purchase category (e.g., "Groceries", "Travel") and amount to see the optimal card recommendation.
*   **Subscription Tracker**: A list of identified "zombie" subscriptions and flagged charges (including potential predatory charges), with status indicators (Flagged, Reviewed, Active).
*   **Credit Health Roadmap**: A personalized dashboard showing a credit health score and a step-by-step actionable roadmap for improvement.
*   **Manual Transaction Entry**: A simple form for users to input purchase details (Amount, Category, Card Used) for the MVP.

### Admin Web-App
*   **Crawler Dashboard**: Real-time status of the Bank Intelligence Engine, including success/failure rates for the 15 prioritized UAE banks.
*   **Data Management**: Interface to view, verify, and manually trigger data refreshes for specific bank documents (KFS, T&Cs).
*   **System Health**: Monitoring of backend services, data ingestion pipelines, and error logs.

## Journeys

### Yield Optimization Journey
1.  **Data Ingestion**: The System Crawler (F-001) fetches and parses KFS documents from prioritized UAE banks (e.g., FAB, ENBD) on a weekly schedule.
2.  **Balance Monitoring**: The user opens the mobile app and views their current account balances.
3.  **Comparison**: The Yield Optimization Engine (F-002) compares the user's current rates against the ingested intelligence.
4.  **Notification**: The system pushes a notification suggesting a higher-yielding alternative (e.g., a specific HYSA or CD).

### Smart Card Selector Journey
1.  **Purchase Intent**: A user is about to make a purchase and opens the app.
2.  **Input**: The user enters the merchant or category (e.g., "Dining") into the Smart Card Selector (F-003).
3.  **Recommendation**: The app analyzes real-time campaign data and recommends the linked card offering the highest cashback/reward for that specific category.

### Zombie Subscription Detection Journey
1.  **Transaction Ingestion**: The user manually enters a recurring charge or the system processes a monthly transaction.
2.  **Activity Analysis**: The system monitors the merchant for 3 months. If no non-recurring activity is detected, the charge is flagged.
3.  **User Review**: The user receives a notification about a potential "zombie" subscription and can review the flag in the Subscription Tracker (F-004).

## Wireframes and flows

*   **Flow: Yield Suggestion**: [User Balance Update] -> [Engine Comparison] -> [Push Notification] -> [App Yield Screen Detail].
*   **Flow: Card Selection**: [User Input Category] -> [Intelligence Lookup] -> [Display Best Card Card].
*   **Flow: Admin Trigger**: [Admin Login] -> [Select Bank] -> [Click Manual Trigger] -> [Crawler Execution] -> [Status Update].

## Important states

*   **Crawler Failure State**: If a bank site is unreachable or a KFS document fails to parse, the Admin Portal must display a specific error code and log the failure for manual intervention.
*   **Data Conflict State**: When a discrepancy exists between a Campaign page and a KFS, the UI must display the KFS value as the authoritative source [Assumption AS-020].
*   **Insufficient Data State**: If a user has not entered enough transactions to generate a Credit Health Roadmap, the app must display a prompt requesting more data to improve accuracy.
*   **Offline State**: The mobile app should cache the last successful yield and card recommendations for offline viewing.\n
## Requirement links

*   **F-001 (Bank Intelligence Engine)**: Linked to AC-F-001-01, AC-F-001-02, AC-F-004-01, AC-F-004-02, AC-F-004-03, AC-F-006-01.
*   **F-002 (Yield Optimization Engine)**: Linked to AC-F-002-01, AC-F-002-02, AC-F-002-03, AC-F-002-04.
*   **F-003 (Smart Card Selector)**: Linked to AC-F-003-01, AC-F-003-02, AC-F-003-03.
*   **F-004 (Zombie Subscription Tracker)**: Linked to AC-F-004-01, AC-F-004-02, AC-F-004-03.
*   **F-005 (Credit Health Roadmap)**: Linked to AC-F-005-01, AC-F-005-02.
*   **F-006 (Admin Management Portal)**: Linked to AC-F-006-01, AC-F-006-02.

## Design discretion

*   **Visual Hierarchy**: The Yield Delta (the difference between current and suggested interest) should be highlighted as a primary metric.
*   **Color Coding**: Use distinct colors for "Zombie" subscriptions (e.g., amber/red) versus standard recurring charges.
*   **Admin UI**: The Admin Portal should prioritize a "Traffic Light" system (Green/Yellow/Red) for crawler health status across the 15 prioritized banks.

## Open decisions

*   **BLOCKING: Admin Web-App Permissions**: Specific roles and access levels for the administrative portal have not been defined.
*   **BLOCKING: Scraping Integrity Protocols**: Technical protocols for maintaining data integrity when parsing complex KFS documents without official APIs are unconfirmed.
*   **BLOCKING: Crawler Robustness**: The specific method for handling dynamic JS-heavy bank websites (e.g., headless browsers vs. proxy rotations) is pending.
*   **BLOCKING: Credit Score Logic**: The specific third-party data sources or internal metrics to define the 'Credit Health Score' for the UAE region are pending definition.\n*   **BLOCKING: Admin Portal Tech Stack**: The specific framework and stack for the web-based admin portal are pending LLM recommendation.\n*   **BLOCKING: Security & Encryption**: Specific encryption standards and data retention policies for user transaction data are yet to be defined to ensure UAE compliance.",