Assignment-10_CAT_0001
Explanation Video:caresync-explanation-video.mp4

Project Name: CareSync — Next-Gen Telehealth & Specialist Care Booking Platform
Project Overview and Discussion
CareSync is a full-stack, role-based healthcare booking and telehealth management ecosystem. It connects patients with verified medical specialists, private clinics, and diagnostic centers while providing intelligent AI-driven health assistant capabilities.
What is the Project?
CareSync resolves healthcare accessibility challenges by allowing patients to explore specialist medical profiles, inspect available consultation slots, receive AI-guided health triage, and book in-person or online video consultations with instant payment verification. Medical Specialists (Operators) manage their schedules, view patient appointment queues, and track earnings, while Admins oversee doctor verification, platform metrics, and financial transactions.
Why Should We Develop the Project?
Finding verified, specialized medical care with clear schedules and transparent pricing is a major challenge for patients. CareSync introduces a structured digital ecosystem where appointment slots are guaranteed, payments are secure, patient history is organized, and intelligent AI assists users in selecting the right medical department.
How the System Works
Patients (Users): Search specialists by department, medical condition, location, or consultation fee. Book available slots, consult the built-in AI Health Assistant for initial guidance, complete payments via SSLCommerz/Stripe, and track appointment status in real time.
Specialists & Clinic Providers (Operators): Create professional profiles, set daily availability slots, manage upcoming consultation schedules, view patient lists, and analyze revenue statistics using MongoDB aggregation.
Admins: Review and verify doctor credentials, manage platform categories/departments, oversee all system bookings, and review platform-wide revenue analytics.
Similar Websites / Industry References
Zocdoc (Specialist Search & Appointment Booking)
DocTime(Digital Healthcare Scheduling & Patient Care)
Medwell Solutions (Local Consultation & Diagnostics Booking Workflow)
Mandatory Requirements to Score 100%
GitHub Commits: Maintain at least 20 meaningful commits on the client-side repository and 12 meaningful commits on the server-side repository.
Repository README (README.md): Include project name, clear summary, live deployment URL, test credentials (Admin, Doctor/Operator, Patient), local setup guide, and key features.
Environment Security: Secure database connection strings, JWT secrets, payment API keys, and AI API keys in environment variables (.env.local / .env).
Design Standards: Maintain proper visual hierarchy, harmonious color contrast, balanced whitespace, clear typography, and consistent card heights.
Zero Lorem Ipsum & Browser Alerts: All content must be realistic medical data. Never use standard browser alert(), confirm(), or prompt() calls; use toast notifications (e.g., Sonner, React Hot Toast).
Deployment Guidelines: Deployed live on Vercel/Render with zero CORS, 404, or 504 errors on route reloads. Refreshing private routes must persist authentication states.
Layout & Page Structure
Navbar Requirements
Brand Identity: CareSync logo with modern healthcare icon.
Navigation Links: Home, Find Specialists, Clinics & Departments, How It Works, AI Health Assistant.
Unauthenticated State: Prominent Login and Register buttons.
Authenticated State: User avatar, name, and role badge with dropdown options:
Dashboard (Role-Specific: Admin, Operator, Patient)
My Appointments / Schedule Queue
Profile Settings
Logout Button (clears session and displays toast)
Footer Requirements
Brand logo, health disclaimer statement, copyright notice, quick navigation links, and social links featuring the modern X logo.
Authentication & Authorization System
Technology: BetterAuth / NextAuth or JWT and role-based middleware.
Roles: Admin, Operator (Doctor/Clinic), User (Patient).
User Registration: Name, Email, Password, Role Selection (Patient or Doctor/Operator), Profile Image URL.
User Login: Email and Password authentication with OAuth (Google Login) integration.
Password Validation: Minimum 6 characters, including at least one uppercase letter and one lowercase letter.
Home & Key Pages Requirements
Hero Section: Animated hero banner with search bar for quick specialist lookup by specialty or city.
Dynamic Section 1 (Featured Medical Specialists): Displays top-rated verified doctors fetched dynamically from MongoDB.
Dynamic Section 2 (Browse by Department / Specialty): Interactive category cards (Cardiology, Neurology, Pediatrics, Dermatology, Orthopedics, General Medicine).
Extra Section 1 (How CareSync Works): 4-step workflow: Find Doctor -> Pick Slot -> Instant Payment -> Get Consultation.
Extra Section 2 (Trust Metrics & Patient Feedback): Metrics banner (e.g., 10,000+ Consultations, 98.4% Satisfaction) and testimonial slider.
All Doctors Page: Comprehensive catalog displaying all registered medical specialists with search, department filtering, pricing filters, and instant booking links.
About Us Page: Highlights platform vision, mission, healthcare advisory team, partner medical centers, and core clinical standards.
Contact Page: Contact form (Name, Email, Subject, Message), support hotlines, emergency helpline details, interactive map, and support ticket submission.
My Profile Page: User profile management interface allowing updates to personal information, bio, phone number, and avatar image upload via ImgBB API integration.
Dynamic Role-Based Dashboards

1. Patient Dashboard (/dashboard/patient)
   My Appointments Page: View upcoming and completed consultations with appointment status badges (Pending, Confirmed, Completed, Cancelled).
   Payment History: Review transaction records and download payment receipts.
   Cancel Appointment: Cancel pending appointments with real-time backend updates.
2. Specialist / Operator dashboard (/dashboard/operator)
   Manage Schedule & Slots: Create, edit, and remove consultation time slots (prevent multiple slot creation at a single space of time). During slot creation, input fields take date, start/end time, consultation fee, and mode (In-Person/Online), while doctor ID, clinic affiliation, and doctor name are automatically injected from the active user session token.
   My Patients Queue: View detailed patient lists for scheduled slots, access patient medical history/symptom logs, mark attendance, update appointment progress (Pending -> In-Progress -> Completed), write and issue digital prescriptions, and attach downloadable consultation notes.
   Analytics & Earnings: Dynamic MongoDB aggregation stats showing total appointments, revenue generated, and patient feedback scores.
3. Admin Dashboard (/dashboard/admin)
   Doctor Verification & Management: Review pending doctor applications, inspect submitted medical license documents/certificates, approve or reject doctor listings, toggle specialist verification badges, suspend/reactivate doctor accounts, and manage user roles across the platform.
   Global Overview Analytics: Aggregation dashboard showcasing total platform revenue, total users, active appointments, and top specialties.
   Transaction Audit: Monitor all payment records processed through SSLCommerz / Stripe.
   Payment Integration (SSLCommerz[Recommended] / Stripe)
   Payment Flow: Secure payment gateway connection for confirming appointment bookings.
   Sandbox Configuration: Full setup on Node.js/Express backend and Next.js client.
   Status Handlers: Handle /success, /fail, and /cancel callback redirects smoothly.
   Database Record: Save transaction IDs, booking references, payment status (Paid/Unpaid), and timestamp in MongoDB.
   AI Integration (AI Assistant)
   Technology: Flexible AI Integration using any preferred AI SDK or provider (e.g., Google AI Studio / Gemini API SDK, OpenAI SDK, Vercel AI SDK, or Anthropic SDK) on the backend.
   Feature — CareSync AI Health Assistant:
   Interactive chat interface powered by an LLM backend for patients to describe symptoms or healthcare questions.
   Provides initial health triage guidance, recommends appropriate medical departments (e.g., "Based on your symptoms, consulting a Cardiologist is recommended"), and suggests relevant specialists available on the platform.
   Includes safety disclaimers emphasizing that AI recommendations do not replace professional medical advice.
   Technical Challenges (Mandatory 4 Requirements)

Challenge
Topic
Implementation Details
Challenge 1
MongoDB Aggregation Pipeline
Implement an analytical endpoint (GET /api/analytics/operator) utilizing $match, $group, and $project to calculate total revenue, monthly appointment volume, and average patient ratings per doctor.
Challenge 2
Slot Collision & Double-Booking Prevention
Before saving a booking, verify that the requested doctor ID, date, and time slot are not already booked with a Confirmed status. Reject colliding requests with a clean error response.
Challenge 3
Role-Based Token Middleware
Secure API routes (/api/appointments, /api/slots, /api/admin/\*) using JWT. Validate user identity and reject unauthorized access attempts with 401/403 statuses.
Challenge 4
Compound Query, Pagination & Filtering
Implement a backend search API for doctors supporting compound multi-field filtering (department, min/max fee, location) with sorting and server-side .skip() and .limit() pagination.

Optional Requirements (For Distinction)
Theme Toggle: Dark and Light mode support with persistent user preference storage.
Downloadable PDF Consultation Invoice: Generate downloadable PDF receipts containing appointment details, doctor registration number, fee breakdown, and payment confirmation.
Saved Specialists / Wishlist: Allow authenticated patients to bookmark preferred specialists for quick booking.
Recommended Tech Stack Summary
Layer
Recommended Technology Stack
Frontend Framework
Next.js (App Router) with TypeScript[recommended] / JavaScript
UI Components & Styling
Tailwind CSS v4 + ShadCN UI / Hero UI / DaisyUI
Animations & Icons
Framer Motion / Motion, Lucide-React Icons
Authentication
BetterAuth (with MongoDB adapter) or JWT
Backend API
Express.js (Node.js) or Next.js Route Handlers / Server Actions with Modular pattern
Database Architecture
MongoDB Atlas
Payment Gateway
SSLCommerz Sandbox[recommended] / Stripe Payment API
AI Integration
Any AI SDK (e.g., Gemini API SDK, Vercel AI SDK, OpenAI SDK, Anthropic SDK)
Deployment Platform
Vercel (Frontend/Fullstack) & Render / Vercel (Backend API)

What to Submit
Admin Email: admin@caresync.com
Admin Password: Admin@1234
Live Site Link: https://caresync-health.vercel.app
GitHub Repository (Client): Public GitHub Link
GitHub Repository (Server-side): Public GitHub Link
