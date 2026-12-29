<?php
namespace App\Http\Controllers;

use App\Models\Owner;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\DB;
use Illuminate\Validation\Rule;

class OwnerController extends Controller
{
    public function store(Request $request)
    {
        $data = $request->validate([
            'name' => 'required',
            'email' => 'required|email|unique:owners,email',
            'branch_id' => 'required|exists:branches,id',
            'pets' => 'array',
        ]);

        $owner = DB::transaction(function () use ($data) {
            $owner = Owner::create($data);
            $owner->pets()->createMany($data['pets'] ?? []);

            return $owner;
        });

        return $owner->load('pets');
    }

    public function update(Request $request, Owner $owner)
    {
        $owner->update($request->validate([
            'email' => ['email', Rule::unique('owners')->ignore($owner)],
            'phone' => 'nullable|string',
        ]));

        return ['ok' => true];
    }

    /** The newest visit of each pet, over a relation that picks one row. */
    public function pets(Owner $owner)
    {
        return $owner->pets()->with('lastVisit')->get()->map(fn ($pet) => [
            'name' => $pet->name,
            'last' => $pet->lastVisit?->starts_at,
        ]);
    }

    public function merge(Request $request, Owner $owner)
    {
        $other = Owner::findOrFail($request->integer('into'));
        DB::table('pets')->where('owner_id', $owner->id)->update(['owner_id' => $other->id]);
        $owner->delete();

        return $other->only('id', 'name');
    }

    public function allergy(Request $request, \App\Models\Pet $pet)
    {
        $pet->allergies()->syncWithoutDetaching([$request->integer('medicine') => ['severity' => $request->severity]]);

        return $pet->allergies()->pluck('medicines.name');
    }
}
