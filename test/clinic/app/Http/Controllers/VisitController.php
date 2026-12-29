<?php
namespace App\Http\Controllers;

use App\Http\Requests\StoreVisitRequest;
use App\Models\Visit;
use App\Services\VisitService;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class VisitController extends Controller
{
    public function __construct(private VisitService $visits)
    {
    }

    /** Five tables in one query. Two of them are only joined to reach the next one. */
    public function index(Request $request)
    {
        $query = DB::table('visits as v')
            ->join('pets as p', 'p.id', '=', 'v.pet_id')
            ->join('owners as o', 'o.id', '=', 'p.owner_id')
            ->leftJoin('vets', 'vets.id', '=', 'v.vet_id')
            ->leftJoin('invoices as i', function ($join) {
                $join->on('i.visit_id', '=', 'v.id')->where('i.status', '<>', 'void');
            })
            ->whereNull('p.deleted_at')
            ->select('v.id', 'v.starts_at', 'p.name as pet', 'o.name as owner', 'vets.name as vet', 'i.total');

        if ($request->vet) {
            $query->where('v.vet_id', $request->vet);
        }
        if ($request->from && $request->to) {
            $query->whereBetween('v.starts_at', [$request->from, $request->to]);
        }

        return $query->orderBy('v.starts_at')->get();
    }

    public function store(StoreVisitRequest $request)
    {
        return response()->json($this->visits->plan($request->validated()), 201);
    }

    /** A transaction in a service, with rows of other tables made in a loop. */
    public function finish(Request $request, Visit $visit)
    {
        $invoice = $this->visits->finish($visit, $request->input('treatments', []));

        return ['number' => $invoice->number, 'total' => $invoice->total];
    }

    public function destroy(Visit $visit)
    {
        DB::transaction(function () use ($visit) {
            $visit->invoice()->delete();
            $visit->delete();
        });

        return response()->noContent();
    }

    /** One statement with conditions that depend on each other. */
    public function reschedule(Request $request, int $id)
    {
        $changed = Visit::whereKey($id)->where('status', 'planned')->update(['starts_at' => $request->date('starts_at'), 'vet_id' => $request->integer('vet_id')]);

        return ['changed' => $changed];
    }
}
