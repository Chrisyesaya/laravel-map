<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

class Visit extends Model
{
    protected $guarded = [];
    protected $casts = ['starts_at' => 'datetime'];

    public function pet() { return $this->belongsTo(Pet::class); }
    public function vet() { return $this->belongsTo(Vet::class); }
    public function treatments() { return $this->hasMany(Treatment::class); }
    public function invoice() { return $this->hasOne(Invoice::class); }

    public function scopeBetween(Builder $query, $from, $to): void
    {
        $query->where('starts_at', '>=', $from)->where('starts_at', '<', $to);
    }
}
