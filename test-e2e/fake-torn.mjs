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
  CCCCCCCCCCCCCCCC: { player_id: 3, name: "Loner", faction: { faction_id: 0, position: "None" } },
};
http.createServer((req, res) => {
  const key = new URL(req.url, "http://x").searchParams.get("key");
  const p = players[key];
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(p || { error: { code: 2, error: "Incorrect key" } }));
}).listen(8799, "127.0.0.1", () => console.log("fake torn up"));
