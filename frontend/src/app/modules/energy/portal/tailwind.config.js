/**
 * Tailwind پرتال مشترکین (پروژه‌ی `portal` در angular.json؛ Angular اول ریشه‌ی پروژه را می‌گردد).
 * پایه همان پیکربندی پنل است (توکن‌های معنایی، قلم، حالت تیره) و فقط رنگ‌ها هویت انرهاب را می‌گیرند:
 * آبی شعله، فیروزه‌ای و طلایی سکه، از لوگوی enerhub (public/enerhub-*.svg).
 * `indigo` هم همان آبی انرهاب می‌شود تا کامپوننت‌های مشترک (دکمه‌ی اصلی، حلقه‌ی فوکوس) بی‌تغییر رنگ پرتال را بگیرند.
 */
const base = require('../../../../../tailwind.config.js');

const enerhubBlue = {
  50: '#eef3fc', 100: '#dce6f8', 200: '#bccdf1', 300: '#8eabe5', 400: '#5d84d6', 500: '#3a65c4',
  600: '#2350b0', 700: '#1e449c', 800: '#19398a', 900: '#132d6c', 950: '#0c1d47',
};
const enerhubTeal = {
  50: '#ecfafb', 100: '#cff1f3', 200: '#a3e2e7', 300: '#6bccd4', 400: '#36b2bd', 500: '#21a2b0',
  600: '#1b8794', 700: '#176d78', 800: '#165a63', 900: '#144b53', 950: '#082f35',
};
const enerhubGold = {
  50: '#fff9eb', 100: '#fef0c7', 200: '#fde08b', 300: '#fbd069', 400: '#f8b850', 500: '#eaa640',
  600: '#cc822b', 700: '#a8641f', 800: '#884f1d', 900: '#70411b', 950: '#40220b',
};

/** @type {import('tailwindcss').Config} */
module.exports = {
  presets: [base],
  content: {
    relative: true,
    files: [
      './**/*.{html,ts}',
      // کامپوننت‌های مشترکی که پرتال به کار می‌برد
      '../../../shared/components/action-button/*.ts',
      '../../../shared/components/loading-skeleton/*.ts',
      '../../../shared/components/web-update-bar/*.ts',
    ],
  },
  theme: {
    extend: {
      colors: {
        brand: enerhubBlue,
        indigo: enerhubBlue,
        teal: enerhubTeal,
        gold: enerhubGold,
      },
    },
  },
};
