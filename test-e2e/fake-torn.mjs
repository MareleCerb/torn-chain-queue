import http from "node:http";
const players = {
  AAAAAAAAAAAAAAAA: { player_id: 1, name: "Boss", faction: { faction_id: 50424, faction_name: "Ethereal Blade", position: "Leader" } },
  BBBBBBBBBBBBBBBB: { player_id: 2, name: "KiwiGuy26", faction: { faction_id: 50424, faction_name: "Ethereal Blade", position: "Member" } },
  DDDDDDDDDDDDDDDD: { player_id: 4514625, name: "Hashul", faction: { faction_id: 60000, faction_name: "Test Blade", position: "Leader" } },
  EEEEEEEEEEEEEEEE: { player_id: 4514625, name: "Hashul", faction: { faction_id: 50424, faction_name: "Ethereal Blade", position: "Member" } },
  FFFFFFFFFFFFFFFF: { player_id: 5, name: "Cardy", faction: { faction_id: 70000, faction_name: "Card Test", position: "Leader" } },
  GGGGGGGGGGGGGGGG: { player_id: 6, name: "Mate", faction: { faction_id: 70000, faction_name: "Card Test", position: "Member" } },
  HHHHHHHHHHHHHHHH: { player_id: 7, name: "Alerty", faction: { faction_id: 80000, faction_name: "Alert Test", position: "Leader" } },
  IIIIIIIIIIIIIIII: { player_id: 8, name: "Buddy", faction: { faction_id: 80000, faction_name: "Alert Test", position: "Member" } },
  JJJJJJJJJJJJJJJJ: { player_id: 10, name: "Watchy", faction: { faction_id: 95000, faction_name: "Health Test", position: "Leader" } },
  KKKKKKKKKKKKKKKK: { player_id: 11, name: "Pal", faction: { faction_id: 95000, faction_name: "Health Test", position: "Member" } },
  LLLLLLLLLLLLLLLL: { player_id: 12, name: "Chainy", faction: { faction_id: 97000, faction_name: "Chain Test", position: "Leader" } },
  NNNNNNNNNNNNNNNN: { player_id: 13, name: "Mo", faction: { faction_id: 97000, faction_name: "Chain Test", position: "Member" } },
  OOOOOOOOOOOOOOOO: { player_id: 14, name: "Pip", faction: { faction_id: 97000, faction_name: "Chain Test", position: "Member" } },
  PPPPPPPPPPPPPPPP: { player_id: 15, name: "Lumi", faction: { faction_id: 98000, faction_name: "Light Test", position: "Leader" } },
  QQQQQQQQQQQQQQQQ: { player_id: 16, name: "Thumb", faction: { faction_id: 99000, faction_name: "Touch Test", position: "Leader" } },
  RRRRRRRRRRRRRRRR: { player_id: 17, name: "Finger", faction: { faction_id: 99000, faction_name: "Touch Test", position: "Member" } },
  SSSSSSSSSSSSSSSS: { player_id: 18, name: "Forcy", faction: { faction_id: 96000, faction_name: "Force Test", position: "Leader" } },
  TTTTTTTTTTTTTTTT: { player_id: 19, name: "Folk", faction: { faction_id: 96000, faction_name: "Force Test", position: "Member" } },
  CCCCCCCCCCCCCCCC: { player_id: 3, name: "Loner", faction: { faction_id: 0, position: "None" } },
};
// Budget test: 20 members of faction 90000, keys M000000000000001 to M000000000000020 (the first one is Leader).
for (let i = 1; i <= 20; i++) {
  const key = "M" + String(i).padStart(15, "0");
  players[key] = { player_id: 9000 + i, name: "Sim" + i, faction: { faction_id: 90000, faction_name: "Sim Blade", position: i === 1 ? "Leader" : "Member" } };
}
http.createServer((req, res) => {
  const key = new URL(req.url, "http://x").searchParams.get("key");
  const p = players[key];
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(p || { error: { code: 2, error: "Incorrect key" } }));
}).listen(8799, "127.0.0.1", () => console.log("fake torn up"));
