<?php
namespace App\Models;

use Illuminate\Database\Eloquent\Model;

class Medicine extends Model
{
    public $timestamps = false;
    protected $guarded = [];

    public function supplier() { return $this->belongsTo(Supplier::class); }
}
