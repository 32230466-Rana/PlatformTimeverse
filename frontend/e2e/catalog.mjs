import { readFileSync, writeFileSync } from 'node:fs';
import { api } from './seed.mjs';
const u = JSON.parse(readFileSync('./users.json', 'utf8'));
const cats = {};
for (const name of ['Tech & Digital', 'Design & Media', 'Languages', 'Education', 'Lifestyle']) {
  const r = await api('/api/categories', { method: 'POST', body: { name }, token: u.admin.token });
  if (r.status !== 201) throw new Error('cat ' + JSON.stringify(r.data)); cats[name] = r.data.data.id;
}
const svc = async (who, categoryName, title, description, durationMinutes, costMinutes) => {
  const r = await api('/api/services', { method: 'POST', body: { categoryId: cats[categoryName], title, description, durationMinutes, costMinutes }, token: u[who].token });
  if (r.status !== 201) throw new Error('svc ' + JSON.stringify(r.data)); return r.data.data.id;
};
const services = {
  web: await svc('hassan', 'Tech & Digital', 'Build a Small Website', 'Bring an idea to life. Learn how to build a beautiful, responsive website in a guided one-on-one session.', 120, 120),
  photo: await svc('jineen', 'Design & Media', 'Photography Basics', 'Discover composition, natural light and camera settings. Leave with photographs you are proud of.', 90, 90),
  english: await svc('jineen', 'Languages', 'English Conversation', 'Build confidence in everyday conversation through relaxed, practical exercises.', 60, 60),
  baking: await svc('hassan', 'Lifestyle', 'Baking for Beginners', 'Learn the foundations of baking, from kneading dough to beautifully golden pastries.', 120, 120),
  coding: await svc('hassan', 'Education', 'Introduction to Coding', 'Understand the essentials of programming with a guided hands-on lesson.', 60, 60),
};
const w = await api('/api/wishes', { method: 'POST', body: { categoryId: cats['Design & Media'], title: 'A little time to learn design', description: 'I want to learn design and build a portfolio to begin my creative journey. A little time from the community would make a big difference.', targetMinutes: '240' }, token: u.jineen.token });
if (w.status !== 201) throw new Error('wish ' + JSON.stringify(w.data));
writeFileSync('./catalog.json', JSON.stringify({ cats, services, wish: w.data.wish.id }, null, 2));
console.log('ok', Object.keys(services).length, 'services, wish', w.data.wish.id);
