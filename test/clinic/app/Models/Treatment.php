<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Treatment extends Model
{
    public $timestamps = false;
    protected $guarded = [];

    public function visit() { return $this->belongsTo(Visit::class); }
    public function medicine() { return $this->belongsTo(Medicine::class); }

    public function getSubtotalAttribute(): float
    {
        return $this->quantity * $this->price;
    }
}
