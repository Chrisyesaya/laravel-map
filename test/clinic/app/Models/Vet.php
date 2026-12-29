<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

class Vet extends Model
{
    public $timestamps = false;
    protected $guarded = [];
    protected $hidden = ['license_no'];

    protected static function booted(): void
    {
        static::addGlobalScope('active', fn (Builder $query) => $query->where('active', true));
    }

    public function branch() { return $this->belongsTo(Branch::class); }
    public function visits() { return $this->hasMany(Visit::class); }
}
