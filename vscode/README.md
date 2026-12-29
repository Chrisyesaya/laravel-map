# Laravel Map

Shows for each API of a Laravel project what its code does, step by step, and which tables and columns it
reads, changes and sends.

Open the folder of a Laravel project and click the **Laravel Map** icon in the activity bar.

- **APIs** and **Tables** in the side bar: click one to open its map next to your code.
- **An API** begins with its tables and columns. Below them stand its steps, each with its query as it is written in the PHP.
- **In the map**: click a file name to go to that line. Point at a step to see its columns in the diagram.
  Click a table to see every API that uses it.
- **The diagram button** above the lists shows all tables and how they belong together, over the whole editor.
- **Full screen** above the diagram gives it all the space of the editor. `Escape` goes back.
- **Above each controller method**: which API it answers, and what it changes. Click it to see the map.
- **Find API or Table** in the command palette (`Ctrl+Shift+P`) also searches names of columns.
- The map is read again when a PHP file changes, also when you switch to another branch.
- A large project can take minutes. The side bar counts the APIs, and **Stop Reading** ends it.
- **Save Map as HTML** makes one file that opens in any browser. It contains parts of your code, so look at it
  before you share it.

PHP is not needed. The project is only read: none of its code runs, no database is opened, and nothing
leaves the computer.

## Limits

The map comes from reading the code, so names that are chosen while the application runs are not known.
These steps say *Not certain*. A branch is never ruled out, so an API may list tables that some requests do
not touch. *In the answer* is not complete when rows are regrouped on the way. A table without a migration
has only the columns that the code names. Packages in `vendor` are not read.

## Settings

- `laravelMap.codeLens`: show the line above controller methods
- `laravelMap.language`: English (`en`) or Bahasa Indonesia (`id`). The globe above the lists changes it too
- `laravelMap.readOnSave`: read the project again after a PHP file has changed
