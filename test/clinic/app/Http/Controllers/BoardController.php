<?php
namespace App\Http\Controllers;

use App\Http\Resources\OwnerResource;
use App\Models\Invoice;
use App\Models\Medicine;
use App\Models\Owner;
use App\Models\Pet;
use App\Models\Vet;
use App\Models\Visit;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;

class BoardController extends Controller
{
    /** A query as the table, with a filter on what the inner query counts. */
    public function busy(Request $request)
    {
        $perVet = Visit::query()->selectRaw('vet_id, count(*) as amount, max(starts_at) as latest')->groupBy('vet_id');

        return DB::query()->fromSub($perVet, 'load')
            ->join('vets', 'vets.id', '=', 'load.vet_id')
            ->where('load.amount', '>', 1)
            ->get(['vets.name', 'load.amount', 'load.latest']);
    }

    /** Sorted by a column of another table, over a subquery. */
    public function owners(Request $request)
    {
        $owners = Owner::query()
            ->whereIn('id', Pet::select('owner_id')->where('weight', '>', 20))
            ->orderByDesc(Visit::select('starts_at')->join('pets', 'pets.id', '=', 'visits.pet_id')->whereColumn('pets.owner_id', 'owners.id')->latest('starts_at')->limit(1))
            ->withCount('pets')
            ->when($request->boolean('full'), fn ($q) => $q->with('branch'))
            ->get();

        return OwnerResource::collection($owners);
    }

    /** The conditions of the request are applied by a map of functions. */
    public function filter(Request $request)
    {
        $query = Visit::query();
        $filters = [
            'status' => fn ($q, $value) => $q->where('status', $value),
            'species' => fn ($q, $value) => $q->whereHas('pet', fn ($pet) => $pet->where('species_id', $value)),
        ];

        foreach ($filters as $name => $apply) {
            if ($request->has($name)) {
                $apply($query, $request->input($name));
            }
        }

        return $query->pluck('reason', 'id');
    }

    /** Either one or the other, and only what both share is sent. */
    public function agenda(Request $request)
    {
        $query = $request->user_type === 'vet'
            ? Visit::where('vet_id', $request->id)
            : Visit::whereHas('pet', fn ($q) => $q->where('owner_id', $request->id));

        return $query->between(now(), now()->addWeek())->get()->map->only(['id', 'starts_at']);
    }

    /** Rows that are changed in parts, each by its own condition. */
    public function restock(Request $request)
    {
        foreach ($request->input('items', []) as $item) {
            DB::table('medicines')->updateOrInsert(['name' => $item['name']], ['stock' => $item['stock'], 'unit_price' => $item['price'], 'supplier_id' => 1]);
        }

        return DB::table('medicines')->where('stock', '<', 1)->count();
    }

    /** SQL that changes one table with the rows of another. */
    public function void(int $id)
    {
        return DB::update('update invoices set status = ? where visit_id in (select id from visits where status = ? and vet_id = ?)', ['void', 'cancelled', $id]);
    }

    /** Values that a query puts together and names again. */
    public function ages()
    {
        return Pet::query()
            ->join('species as s', 's.id', '=', 'pets.species_id')
            ->select('s.name as kind')
            ->selectRaw('avg(pets.weight) as average, min(pets.born_on) as oldest')
            ->groupBy('s.name')
            ->having('average', '>', 1)
            ->orderBy('kind')
            ->get();
    }

    /** The relation is asked for by the row, not by the query. */
    public function debts()
    {
        return Owner::whereHas('pets.visits.invoice', fn ($q) => $q->unpaid())->get()->map(function (Owner $owner) {
            $open = Invoice::unpaid()->whereRelation('visit.pet', 'owner_id', $owner->id)->get();

            return ['owner' => $owner->name, 'open' => $open->sum(fn ($i) => $i->total - $i->paid_total)];
        });
    }

    /** Rows are read in parts and changed one by one. */
    public function expire()
    {
        $done = 0;
        Visit::where('status', 'planned')->where('starts_at', '<', now()->subDay())->chunkById(100, function ($visits) use (&$done) {
            foreach ($visits as $visit) {
                $visit->status = 'missed';
                $visit->notes = trim($visit->notes.' missed');
                $visit->save();
                $done++;
            }
        });

        return ['done' => $done];
    }

    public function vet(Vet $vet)
    {
        return $vet->loadCount(['visits as done' => fn ($q) => $q->where('status', 'done')])->load(['branch', 'visits' => fn ($q) => $q->with('pet:id,name')->select('id', 'pet_id', 'vet_id')]);
    }

    public function replace(Request $request, Pet $pet)
    {
        $pet->allergies()->sync($request->input('medicines', []));
        $pet->load('allergies.supplier');

        return $pet->allergies->map(fn (Medicine $m) => $m->name.' ('.$m->supplier->name.')');
    }
}
