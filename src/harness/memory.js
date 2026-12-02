// Persistent notebook: lessons, proven skill sequences and a coarse resource map.
// Run index 1 starts empty; later runs load what earlier runs learned.
import fs from 'node:fs';
import path from 'node:path';

export class Notebook {
  constructor(dir) {
    fs.mkdirSync(dir, { recursive: true });
    this.file = path.join(dir, 'notebook.json');
    this.data = { lessons: [], skills: {}, map: {} };
  }

  reset() {
    this.data = { lessons: [], skills: {}, map: {} };
    this.save();
  }

  load() {
    try {
      this.data = { lessons: [], skills: {}, map: {}, ...JSON.parse(fs.readFileSync(this.file, 'utf8')) };
    } catch {
      this.data = { lessons: [], skills: {}, map: {} };
    }
  }

  save() {
    // write-then-rename: a reader (or a crash) never sees half a notebook
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  /** @returns {boolean} true if this lesson is new */
  addLesson(text, runId) {
    if (this.data.lessons.some((l) => l.text === text)) return false;
    this.data.lessons.push({ text, run_id: runId });
    return true;
  }

  addSkill(milestone, steps, runId) {
    if (!steps.length) return false;
    const cur = this.data.skills[milestone];
    if (cur && cur.steps.length <= steps.length) return false;
    this.data.skills[milestone] = { steps: [...steps], run_id: runId };
    return true;
  }

  /** @returns {boolean} true if a new location was stored */
  rememberResource(category, pos) {
    const list = (this.data.map[category] ||= []);
    if (list.some((p) => Math.hypot(p.x - pos.x, p.z - pos.z) < 8)) return false;
    list.push({ x: Math.round(pos.x), y: Math.round(pos.y), z: Math.round(pos.z) });
    if (list.length > 6) list.shift();
    return true;
  }

  nearestResource(category, from) {
    const list = this.data.map[category] || [];
    if (!list.length) return null;
    return [...list].sort((a, b) => Math.hypot(a.x - from.x, a.z - from.z) - Math.hypot(b.x - from.x, b.z - from.z))[0];
  }

  promptLessons(max = 6) {
    return this.data.lessons.slice(-max).map((l) => l.text);
  }
}
