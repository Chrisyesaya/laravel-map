<?php
namespace App\Http\Controllers;

use App\Http\Resources\PetCardResource;
use App\Http\Resources\PetResource;
use App\Models\Pet;
use App\Repositories\PetRepository;
use Illuminate\Http\Request;

class PetController extends Controller
{
    public function __construct(private PetRepository $pets)
    {
    }

    /** Conditions on lines of their own, some of them only when the request asks for it. */
    public function index(Request $request)
    {
        $query = Pet::query()->with(['owner.branch', 'species']);

        if ($request->filled('species')) {
            $query->where('species_id', $request->integer('species'));
        }

        $query->when($request->min_weight, function ($q, $weight) {
            $q->where('weight', '>=', $weight);
        });

        if ($request->boolean('young')) {
            $query->whereNotNull('born_on')->orderByDesc('born_on');
        } else {
            $query->orderBy('name');
        }

        return PetCardResource::collection($query->paginate(20));
    }

    /** Through a repository, a scope with a condition in it, and a scope that asks for a relation. */
    public function search(Request $request)
    {
        return $this->pets->find($request->string('q'), $request->integer('branch'));
    }

    /** Relations inside relations, a pivot column, and a resource that is made of other resources. */
    public function show(Pet $pet)
    {
        $pet->load(['visits' => fn ($q) => $q->where('status', 'done')->latest('starts_at'), 'visits.treatments.medicine', 'allergies']);

        return new PetResource($pet);
    }

    public function update(Request $request, Pet $pet)
    {
        $data = $request->validate(['name' => 'required|string', 'weight' => 'numeric']);
        $pet->fill($data)->save();

        return $pet->only(['id', 'name', 'weight']);
    }

    public function destroy(Pet $pet)
    {
        abort_if($pet->visits()->where('status', 'planned')->exists(), 409);
        $pet->delete();

        return response()->noContent();
    }
}
