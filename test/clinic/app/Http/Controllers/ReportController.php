<?php
namespace App\Http\Controllers;

use App\Models\Branch;
use App\Models\Medicine;
use App\Models\Vet;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class ReportController extends Controller
{
    /** Written in SQL, with a CTE and a condition that is added in PHP. */
    public function income(Request $request)
    {
        $sql = 'with paid as (
                    select p.invoice_id, sum(p.amount) as amount from payments p group by p.invoice_id
                )
                select b.name, sum(paid.amount) as income
                from paid
                join invoices i on i.id = paid.invoice_id
                join visits v on v.id = i.visit_id
                join vets t on t.id = v.vet_id
                join branches b on b.id = t.branch_id
                where i.status <> ?';
        $values = ['void'];

        if ($request->city) {
            $sql .= ' and b.city = ?';
            $values[] = $request->city;
        }

        return DB::select($sql.' group by b.name', $values);
    }

    /** Raw parts inside a builder. */
    public function medicines()
    {
        return DB::table('treatments')
            ->join('medicines', 'medicines.id', '=', 'treatments.medicine_id')
            ->join('suppliers', 'suppliers.id', '=', 'medicines.supplier_id')
            ->selectRaw('medicines.name, suppliers.name as supplier, sum(treatments.quantity) as used, sum(treatments.quantity * treatments.price) as income')
            ->whereRaw('medicines.stock > ?', [0])
            ->groupBy('medicines.name', 'suppliers.name')
            ->havingRaw('sum(treatments.quantity) > 10')
            ->orderByRaw('used desc')
            ->get();
    }

    /** A subquery as a table, and one as a column. */
    public function vets()
    {
        $visits = DB::table('visits')->select('vet_id', DB::raw('count(*) as amount'))->where('status', 'done')->groupBy('vet_id');

        return Vet::query()
            ->joinSub($visits, 'done', 'done.vet_id', '=', 'vets.id')
            ->select('vets.name', 'done.amount')
            ->addSelect(['branch' => Branch::select('name')->whereColumn('branches.id', 'vets.branch_id')])
            ->get();
    }

    public function branches()
    {
        return Branch::withCount(['owners', 'pets as cats' => fn ($q) => $q->whereRelation('species', 'name', 'cat')])
            ->withSum('vets as active_vets', 'active')
            ->orderBy('name')
            ->get();
    }

    /** Two queries that are put under each other. */
    public function contacts()
    {
        $owners = DB::table('owners')->select('name', 'email')->whereNull('deleted_at');

        return DB::table('suppliers')->select('name', 'email')->union($owners)->orderBy('name')->get();
    }

    public function shortages()
    {
        return Medicine::with('supplier')->where('stock', '<', 5)->get()
            ->groupBy('supplier.name')
            ->map(fn ($medicines) => $medicines->pluck('name'));
    }

    /** Suppliers who are customers as well. No foreign key says that these columns belong together. */
    public function partners(Request $request)
    {
        $query = DB::table('suppliers')->join('owners', 'owners.email', '=', 'suppliers.email');

        if ($request->branch) {
            $query->join('branches', function ($join) {
                $join->on('branches.id', '=', 'owners.branch_id')->on('branches.name', '=', 'suppliers.name');
            })->where('branches.id', $request->branch);
        }

        return $query->get(['suppliers.name', 'owners.phone']);
    }
}
