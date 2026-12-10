# PG Learning — Full-stack e-learning platform

**Stack:** Node.js + Express (server) · SQLite via better-sqlite3 (DBMS) · JWT + bcrypt (auth) · Multer (video upload) · Claude API (doubt chatbot) · plain HTML/JS frontend (light-blue theme).

## Run
```bash
npm install
cp .env.example .env     # then edit JWT_SECRET, TEACHER_CODE, ANTHROPIC_API_KEY
npm start                # http://localhost:3000
```
First run creates `pg_learning.db` and seeds demo courses.
Demo teacher: `teacher@pg.com` / `teacher123` (change/delete it in production).
Students sign up themselves. Teachers need the `TEACHER_CODE` from `.env`.

## Database tables
users · courses · videos · progress (user_id, video_id) · chat_messages

## API
| Method | Route | Who |
|---|---|---|
| POST | /api/auth/register, /api/auth/login | public |
| GET | /api/me · PUT /api/me/goal | logged in |
| GET | /api/courses?category= · /api/courses/:id | logged in |
| POST/DELETE | /api/courses · /api/courses/:id | teacher |
| POST | /api/courses/:id/videos (link or file) · DELETE /api/videos/:id | teacher |
| POST/DELETE | /api/videos/:id/complete | student |
| GET | /api/progress?category= | student |
| GET | /api/teacher/stats | teacher |
| POST | /api/chat · GET /api/chat/history | logged in |

## Production notes
Use HTTPS, a strong JWT_SECRET, a reverse proxy (nginx), cloud/S3 storage + CDN for videos, and PostgreSQL if you expect heavy traffic (only `db.js` and the queries need porting).
