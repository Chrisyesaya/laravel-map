// A clinic whose code is written in the ways that are easy to misread. What each API does was worked out from the PHP
// before the map was looked at. Then the clinic ran in Laravel 12.0.0 on SQLite, and what its SQL and its answers showed
// decided in the places where the two differed: clinic/laravel.txt. Three kinds of columns are counted by the rules of
// the README and not by that SQL: created_at and updated_at that Eloquent writes, the own key of a table that only a
// relation needs, and the column by which the database finds the rows that it deletes itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { analyze } from "../src/analyze.ts";

/** R: read, W: changed, S: in the answer, D: rows are deleted. */
const TRUTH = `
GET /api/pets
  pets      R born_on deleted_at id name owner_id species_id weight | S id name
  owners    R branch_id deleted_at id name | S name
  branches  R city id | S city
  species   R id name | S name
GET /api/pets/search
  pets      R deleted_at name owner_id | S born_on created_at deleted_at id name owner_id species_id updated_at weight
  owners    R branch_id deleted_at id phone
  visits    R pet_id
GET /api/pets/{pet}
  pets       R born_on deleted_at id name | S born_on name
  visits     R pet_id starts_at status | S starts_at
  treatments R description medicine_id price quantity visit_id | S description price quantity
  medicines  R id name | S name
  allergies  R medicine_id pet_id severity | S severity
PUT /api/pets/{pet}
  pets      R deleted_at id name weight | W name weight | S id name weight
DELETE /api/pets/{pet}
  pets      R deleted_at id | W deleted_at
  visits    R pet_id status
POST /api/pets/{pet}/allergies
  pets      R deleted_at id
  allergies R medicine_id pet_id | W medicine_id pet_id severity
  medicines R id name | S name
GET /api/visits
  visits    R id pet_id starts_at vet_id | S id starts_at
  pets      R deleted_at id name owner_id | S name
  owners    R id name | S name
  vets      R id name | S name
  invoices  R status total visit_id | S total
POST /api/visits
  pets      R deleted_at id
  vets      R active id name | S id name
  visits    R starts_at vet_id | W pet_id reason starts_at status vet_id | S created_at id pet_id reason starts_at status updated_at vet_id
POST /api/visits/{visit}/finish
  visits      R id | W status
  medicines   R id stock unit_price | W stock
  stock_moves W amount kind medicine_id visit_id
  treatments  W description medicine_id price quantity visit_id
  invoices    R number total | W issued_on number status total visit_id | S number total
PATCH /api/visits/{id}
  visits    R id status | W starts_at vet_id
DELETE /api/visits/{visit}
  visits      R id | D
  invoices    R visit_id | D
  treatments  R visit_id | D
  stock_moves R visit_id | W visit_id
GET /api/invoices
  invoices  R id issued_on number status total visit_id | S id number total
  visits    R id pet_id
  pets      R id name owner_id | S name
GET /api/invoices/late
  invoices  R id issued_on number paid_total total visit_id | S id number paid_total total visit_id
  visits    R id pet_id | S created_at id notes pet_id reason starts_at status updated_at vet_id
  pets      R deleted_at id name owner_id | S id name
  owners    R deleted_at email id
POST /api/invoices/{invoice}/pay
  invoices  R id paid_total total | W paid_total status
  payments  R amount invoice_id | W amount invoice_id method | S amount
GET /api/reports/income
  payments  R amount invoice_id | S amount
  invoices  R id status visit_id
  visits    R id vet_id
  vets      R branch_id id
  branches  R city id name | S name
GET /api/reports/medicines
  treatments R medicine_id price quantity | S price quantity
  medicines  R id name stock supplier_id | S name
  suppliers  R id name | S name
GET /api/reports/vets
  visits    R status vet_id
  vets      R active branch_id id name | S name
  branches  R id name | S name
GET /api/reports/branches
  branches  R name | S city created_at id name updated_at
  owners    R branch_id deleted_at id
  pets      R deleted_at owner_id species_id
  species   R id name
  vets      R active branch_id | S active
GET /api/reports/contacts
  suppliers R email name | S email name
  owners    R deleted_at email name | S email name
GET /api/reports/shortages
  medicines R name stock supplier_id | S name
  suppliers R id name | S name
GET /api/reports/partners
  suppliers R email name | S name
  owners    R branch_id email phone | S phone
  branches  R id name
POST /api/owners
  owners    R email | W branch_id email name | S branch_id created_at email id name updated_at
  branches  R id
  pets      R deleted_at owner_id | W owner_id | S born_on created_at deleted_at id name owner_id species_id updated_at weight
PUT /api/owners/{owner}
  owners    R deleted_at email id | W email phone
GET /api/owners/{owner}/pets
  owners    R deleted_at id
  pets      R deleted_at name owner_id | S name
  visits    R id pet_id starts_at | S starts_at
POST /api/owners/{owner}/merge
  owners    R deleted_at id name | W deleted_at | S id name
  pets      R owner_id | W owner_id
GET /api/board/busy
  visits    R starts_at vet_id | S starts_at
  vets      R id name | S name
GET /api/board/owners
  owners    R branch_id deleted_at email id phone | S email id phone
  pets      R deleted_at id owner_id weight
  visits    R pet_id starts_at
  branches  R id name | S name
GET /api/board/filter
  visits    R id pet_id reason status | S id reason
  pets      R deleted_at id species_id
GET /api/board/agenda
  visits    R id pet_id starts_at vet_id | S id starts_at
  pets      R deleted_at id owner_id
POST /api/board/restock
  medicines R name stock | W name stock supplier_id unit_price
POST /api/board/void/{id}
  invoices  R visit_id | W status
  visits    R id status vet_id
GET /api/board/ages
  pets      R born_on deleted_at species_id weight | S born_on weight
  species   R id name | S name
GET /api/board/debts
  owners    R deleted_at id name | S name
  pets      R deleted_at id owner_id
  visits    R id pet_id
  invoices  R paid_total total visit_id | S paid_total total
POST /api/board/expire
  visits    R id notes starts_at status | W notes status
GET /api/board/vets/{vet}
  vets      R active branch_id id | S active branch_id id name
  visits    R id pet_id status vet_id | S id pet_id vet_id
  branches  R id | S city created_at id name updated_at
  pets      R deleted_at id name | S id name
PUT /api/board/pets/{pet}/allergies
  pets      R deleted_at id
  allergies R medicine_id pet_id | W medicine_id pet_id | D
  medicines R id name supplier_id | S name
  suppliers R id name | S name
`;
/** The rows of pets come from the request as they are, so their columns are not known. The step says which they can be at most. */
const UNCERTAIN = ["POST /api/owners"];

const result = analyze(fileURLToPath(new URL("clinic", import.meta.url)), "clinic");
const truth = new Map<string, string[]>();
for (const line of TRUTH.trim().split("\n")) if (line.startsWith(" ")) [...truth.values()].at(-1)!.push(line.trim().replace(/\s+/g, " ")); else truth.set(line, []);

test("every API of the clinic is found", () => assert.deepEqual(result.apis.map((a) => a.id).sort(), [...truth.keys()].sort()));

for (const [id, expected] of truth) test(`the clinic: ${id}`, () => {
  const api = result.apis.find((a) => a.id === id)!, list = (mark: string, columns: string[]) => (columns.length ? [`${mark} ${[...columns].sort().join(" ")}`] : []);
  const found = api.tables.filter((t) => !t.middleware).map((t) => `${t.name} ${[...list("R", t.read), ...list("W", t.write), ...list("S", t.sent), ...(t.actions.includes("delete") && !t.write.includes("deleted_at") ? ["D"] : [])].join(" | ")}`);
  assert.deepEqual(found.sort(), [...expected].sort());
  assert.equal(Boolean(api.unsure), UNCERTAIN.includes(id), "uncertain");
});
