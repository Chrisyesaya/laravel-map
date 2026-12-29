<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Branch extends Model
{
    protected $guarded = [];

    public function owners() { return $this->hasMany(Owner::class); }
    public function vets() { return $this->hasMany(Vet::class); }
    public function pets() { return $this->hasManyThrough(Pet::class, Owner::class); }
}
