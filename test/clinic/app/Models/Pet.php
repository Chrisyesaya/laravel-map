<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\SoftDeletes;

class Pet extends Model
{
    use SoftDeletes;

    protected $fillable = ['owner_id', 'species_id', 'name', 'born_on', 'weight'];

    public function owner() { return $this->belongsTo(Owner::class); }
    public function species() { return $this->belongsTo(Species::class); }
    public function visits() { return $this->hasMany(Visit::class); }
    public function lastVisit() { return $this->hasOne(Visit::class)->latestOfMany('starts_at'); }
    public function allergies() { return $this->belongsToMany(Medicine::class, 'allergies')->withPivot('severity'); }

    public function scopeSearch(Builder $query, ?string $text): Builder
    {
        return $query->when($text, fn ($q) => $q->where(fn ($inner) => $inner
            ->where('pets.name', 'like', "%{$text}%")
            ->orWhereHas('owner', fn ($owner) => $owner->where('phone', $text))));
    }

    public function scopeOfBranch(Builder $query, int $branch): Builder
    {
        return $query->whereHas('owner', fn ($q) => $q->where('branch_id', $branch));
    }
}
