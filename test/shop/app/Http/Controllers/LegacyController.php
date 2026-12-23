<?php
namespace App\Http\Controllers;

use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class LegacyController extends Controller
{
    private const DATABASE = 'legacy';
    private const UNITS = 'erp.dbo.old_unit';

    public function index(Request $request)
    {
        $filter = $request->filled('site') ? 'AND u.site_id = ?' : '';
        $rows = $this->db()->select("
            SELECT u.[Serial No] AS serial, d.name AS site
            FROM [erp].[dbo].[old_unit] u WITH (NOLOCK)
            LEFT JOIN [erp].[dbo].[old_site] AS d ON d.id = u.site_id
            WHERE u.active = 'Y' {$filter}
        ");

        return response()->json(array_map(fn ($row) => ['serial' => trim($row->serial), 'site' => $row->site], $rows));
    }

    public function update(Request $request, int $id)
    {
        $changes = ['changed_at' => now()];
        foreach ($request->only(['a', 'b']) as $field => $value) {
            $changes[$field] = $value;
        }
        $this->db()->table(self::UNITS)->where('id', $id)->update($changes);

        return response()->noContent();
    }

    /** Names given in the query are not columns, and a joined column belongs to its own table. */
    public function totals()
    {
        $rows = $this->db()->table('erp.dbo.old_unit as u')
            ->join('erp.dbo.old_site as d', 'd.id', '=', 'u.site_id')
            ->select('u.brand', 'd.name as site_name')
            ->selectRaw('COUNT(*) AS total, MAX(u.sold_at) AS newest')
            ->whereRaw('u.sold_at > now() - make_interval(days => ?)', [30])
            ->groupBy('u.brand', 'd.name')
            ->orderBy('total')
            ->get();
        foreach ($rows as $row) {
            $row->label = 'x';
        }

        return response()->json($rows->map(fn ($row) => [
            'brand' => $row->brand, 'site' => trim($row->site_name) ?: null, 'total' => $row->total, 'newest' => $row->newest, 'label' => $row->label,
        ]));
    }

    private function db()
    {
        return DB::connection(self::DATABASE);
    }
}
