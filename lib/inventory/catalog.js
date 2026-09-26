export const LEVELS = {
  daily:  { title: 'מקרר ומקפיא', check: 'בדיקה יומית' },
  weekly: { title: 'ארון',        check: 'בדיקה שבועית' },
};

// Display order. Every category belongs to exactly one level, so an item's
// level always follows from its category. The browser gets this list with the
// state, so this is the only place categories are defined.
export const CATEGORIES = [
  { id: 'produce',    level: 'daily',  name: 'ירקות ופירות' },
  { id: 'dairy',      level: 'daily',  name: 'חלבי וביצים' },
  { id: 'meat',       level: 'daily',  name: 'בשרי / דגים' },
  { id: 'frozen',     level: 'daily',  name: 'קפואים' },
  { id: 'food',       level: 'weekly', name: 'אוכל' },
  { id: 'toiletries', level: 'weekly', name: 'טואלטיקה' },
  { id: 'household',  level: 'weekly', name: 'מוצרים לבית (נייר וחומרי ניקוי)' },
];

export const categoryById = id => CATEGORIES.find(c => c.id === id);

// Names are unique regardless of case and spacing (the items_name_unique
// index compares lower(name), so stored names must already be collapsed).
export const cleanName = s => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
