// src/app/cashier/_components/MenuGrid.tsx
"use client";

import { useState } from "react";
import { MENU_ITEMS } from  "../../menu";

interface MenuGridProps {
  onSelectItem: (item: { id: string; name: string; price: number }) => void;
}

export default function MenuGrid({ onSelectItem }: MenuGridProps) {
  const [query, setQuery] = useState("");
  const search = query.trim().toLowerCase();
  const shown = MENU_ITEMS.filter(
    (item) =>
      item.name.toLowerCase().includes(search) ||
      item.category.toLowerCase().includes(search)
  );

  return (
    <div>
      <h2 className="text-xl font-bold mb-4">Quick Menu</h2>
      <input
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Search a meal, drink or side"
        aria-label="Search the menu"
        className="w-full mb-4 rounded-lg border border-gray-300 bg-white p-3"
      />
      {shown.length === 0 && <p className="text-gray-500">No meal matches “{query}”.</p>}
      <div className="grid grid-cols-3 gap-4">
        {shown.map((item) => (
          <button
            key={item.id}
            onClick={() =>
              onSelectItem({ id: String(item.id), name: item.name, price: item.price })
            }
            className="min-h-28 bg-white border-2 border-gray-200 hover:border-amber-500 rounded-xl flex flex-col justify-between p-4 shadow-sm text-left transition-all active:scale-95"
          >
            <span className="font-semibold text-lg leading-tight">{item.name}</span>
            <span className="text-amber-600 font-bold">KES {item.price}</span>
          </button>
        ))}
      </div>
    </div>
  );
}