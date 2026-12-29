<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Model;

class Invoice extends Model
{
    protected $guarded = [];

    public function visit() { return $this->belongsTo(Visit::class); }
    public function payments() { return $this->hasMany(Payment::class); }

    public function scopeUnpaid(Builder $query): void
    {
        $query->whereColumn('paid_total', '<', 'total');
    }
}
